/**
 * 服务端安全与核心流程集成测试。
 *
 * 覆盖需求验收项：
 * - 服务端拒绝未授权终端对目标电脑的控制
 * - 拒绝过期或已使用的二维码绑定凭证
 * - 解绑后拒绝新控制指令，包括来自解绑前已建立连接的指令
 * - 指令白名单与参数校验
 * - 状态同步与在线状态
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { WebSocket } from 'ws';
import {
  PROTOCOL_VERSION,
  WS_SUBPROTOCOL,
  idleState,
  type PlaybackState,
  type ServerMessage,
} from '@nmrc/protocol';

import { Hub } from '../src/hub.js';
import { Store } from '../src/store.js';
import { WebSocketServer } from 'ws';
import { createServer, type Server } from 'node:http';

/** 简易测试用客户端：收集服务端消息并支持按类型等待。 */
class TestClient {
  readonly messages: ServerMessage[] = [];
  private waiters: Array<{ pred: (m: ServerMessage) => boolean; from: number; resolve: (m: ServerMessage) => void }> = [];
  closed = false;
  closeCode: number | null = null;

  constructor(readonly ws: WebSocket) {
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString()) as ServerMessage;
      const index = this.messages.length;
      this.messages.push(msg);
      this.waiters = this.waiters.filter((w) => {
        // 必须满足起始位置约束，否则先前已到达的旧消息会命中新的等待
        if (index >= w.from && w.pred(msg)) {
          w.resolve(msg);
          return false;
        }
        return true;
      });
    });
    ws.on('close', (code) => {
      this.closed = true;
      this.closeCode = code;
    });
  }

  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }

  /**
   * 等待满足条件的消息。
   * fromIndex 指定从第几条消息之后开始查找，避免取到先前已到达的旧消息
   * （例如连续两次申请绑定凭证时，第二次必须等待新的 pair.offer）。
   */
  wait(pred: (m: ServerMessage) => boolean, timeoutMs = 2000, fromIndex = 0): Promise<ServerMessage> {
    const existing = this.messages.slice(fromIndex).find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待消息超时')), timeoutMs);
      this.waiters.push({
        pred,
        from: fromIndex,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  }

  /** 当前已收到的消息条数，用于后续 wait 的起始位置。 */
  get cursor(): number {
    return this.messages.length;
  }

  has(pred: (m: ServerMessage) => boolean): boolean {
    return this.messages.some(pred);
  }

  /** 等待连接关闭。 */
  async waitClose(timeoutMs = 2000): Promise<number | null> {
    if (this.closed) return this.closeCode;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('等待关闭超时')), timeoutMs);
      this.ws.on('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  }
}

interface Harness {
  hub: Hub;
  store: Store;
  port: number;
  http: Server;
  wss: WebSocketServer;
  close: () => Promise<void>;
  connect: () => Promise<TestClient>;
}

async function createHarness(now?: () => number): Promise<Harness> {
  const store = new Store(':memory:');
  const hub = new Hub({ store, publicBaseUrl: 'http://localhost:9999', ...(now ? { now } : {}) });

  const http = createServer();
  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (p) => (p.has(WS_SUBPROTOCOL) ? WS_SUBPROTOCOL : false),
  });
  http.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (ws) => hub.attach(ws));
  });

  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', () => resolve()));
  const addr = http.address();
  const port = typeof addr === 'object' && addr !== null ? addr.port : 0;

  const connect = async (): Promise<TestClient> => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, WS_SUBPROTOCOL);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });
    return new TestClient(ws);
  };

  return {
    hub,
    store,
    port,
    http,
    wss,
    connect,
    close: async () => {
      hub.shutdown();
      wss.close();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      store.close();
    },
  };
}

/** 注册设备并完成桌面端握手。 */
async function connectDesktop(h: Harness, deviceName = 'TestPC'): Promise<{ client: TestClient; deviceId: string; deviceToken: string }> {
  const { deviceId, deviceToken } = h.hub.registerDevice(deviceName);
  const client = await h.connect();
  client.send({
    type: 'desktop.hello',
    protocolVersion: PROTOCOL_VERSION,
    deviceId,
    deviceToken,
    clientVersion: '0.1.0-test',
    deviceName,
  });
  await client.wait((m) => m.type === 'hello.ack');
  return { client, deviceId, deviceToken };
}

/** 申请绑定凭证。仅接受本次请求之后到达的 pair.offer，避免取到旧凭证。 */
async function requestPairing(h: Harness, desktop: TestClient): Promise<string> {
  const from = desktop.cursor;
  desktop.send({ type: 'desktop.pair.request' });
  const offer = await desktop.wait((m) => m.type === 'pair.offer', 2000, from);
  assert.equal(offer.type, 'pair.offer');
  return offer.pairingCode;
}

/** 完成移动端绑定。 */
async function bindMobile(h: Harness, pairingCode: string, clientName = 'iPhone'): Promise<{ client: TestClient; bindingToken: string; bindingId: string; deviceId: string }> {
  const client = await h.connect();
  client.send({
    type: 'mobile.bind',
    protocolVersion: PROTOCOL_VERSION,
    pairingCode,
    clientName,
  });
  const success = await client.wait((m) => m.type === 'bind.success');
  assert.equal(success.type, 'bind.success');
  return {
    client,
    bindingToken: success.bindingToken,
    bindingId: success.bindingId,
    deviceId: success.deviceId,
  };
}

function makeState(seq: number, overrides: Partial<PlaybackState> = {}): PlaybackState {
  return { ...idleState(seq, Date.now()), ...overrides };
}

const validCommand = (commandId: string, name = 'playPause', extra: Record<string, unknown> = {}) => ({
  type: 'mobile.command',
  command: { commandId, name, issuedAt: Date.now(), ...extra },
});

// ---------------------------------------------------------------------------

describe('设备注册与握手', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('桌面端使用正确凭证握手成功', async () => {
    const { client } = await connectDesktop(h);
    const ack = await client.wait((m) => m.type === 'hello.ack');
    assert.equal(ack.type, 'hello.ack');
    assert.equal(ack.role, 'desktop');
  });

  it('拒绝错误的设备凭证', async () => {
    const { deviceId } = h.hub.registerDevice('PC');
    const client = await h.connect();
    client.send({
      type: 'desktop.hello',
      protocolVersion: PROTOCOL_VERSION,
      deviceId,
      deviceToken: 'wrong-token',
      clientVersion: '0.1.0',
      deviceName: 'PC',
    });
    const err = await client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'INVALID_TOKEN');
    assert.equal(err.fatal, true);
  });

  it('拒绝未注册设备', async () => {
    const client = await h.connect();
    client.send({
      type: 'desktop.hello',
      protocolVersion: PROTOCOL_VERSION,
      deviceId: 'dev_nonexistent',
      deviceToken: 'whatever',
      clientVersion: '0.1.0',
      deviceName: 'PC',
    });
    const err = await client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'INVALID_TOKEN');
  });

  it('未鉴权连接下发指令被拒绝', async () => {
    const client = await h.connect();
    client.send(validCommand('c1'));
    const err = await client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'NOT_AUTHENTICATED');
  });

  it('拒绝协议版本不匹配', async () => {
    const client = await h.connect();
    client.send({
      type: 'desktop.hello',
      protocolVersion: 999,
      deviceId: 'x',
      deviceToken: 'y',
      clientVersion: '0.1.0',
      deviceName: 'PC',
    });
    const err = await client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
  });
});

describe('绑定流程', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('完整绑定流程成功', async () => {
    const { client: desktop, deviceId } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    assert.equal(mobile.deviceId, deviceId);
    assert.ok(mobile.bindingToken.length > 20);
    assert.ok(mobile.bindingId.startsWith('bnd_'));
  });

  it('拒绝无效绑定凭证', async () => {
    const client = await h.connect();
    client.send({
      type: 'mobile.bind',
      protocolVersion: PROTOCOL_VERSION,
      pairingCode: 'NOTAREALCODE',
      clientName: 'iPhone',
    });
    const err = await client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'INVALID_TOKEN');
  });

  it('绑定凭证只能使用一次', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    await bindMobile(h, code);

    const second = await h.connect();
    second.send({
      type: 'mobile.bind',
      protocolVersion: PROTOCOL_VERSION,
      pairingCode: code,
      clientName: 'Android',
    });
    const err = await second.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'PAIRING_CONSUMED');
  });

  it('新二维码不自动过期，十年后仍可首次绑定', async () => {
    await h.close();
    let clock = Date.now();
    h = await createHarness(() => clock);
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const offer = desktop.messages.find((m) => m.type === 'pair.offer');
    assert.equal(offer?.type, 'pair.offer');
    assert.equal(offer.expiresAt, 0);
    clock += 10 * 365 * 24 * 60 * 60_000;
    h.store.purgeExpiredPairings(clock);
    const mobile = await bindMobile(h, code);
    assert.ok(mobile.bindingToken);
  });

  it('同一授权多窗口共存，关闭一个不离线，撤销时全部断开', async () => {
    const { client: desktop, deviceId } = await connectDesktop(h);
    const mobile = await bindMobile(h, await requestPairing(h, desktop));
    const sessions = [mobile.client];
    for (let i = 0; i < 2; i++) {
      const client = await h.connect();
      client.send({ type: 'mobile.hello', protocolVersion: PROTOCOL_VERSION, bindingToken: mobile.bindingToken });
      await client.wait((m) => m.type === 'hello.ack');
      sessions.push(client);
    }
    desktop.send({ type: 'desktop.state', state: makeState(12) });
    for (const client of sessions) {
      await client.wait((m) => m.type === 'state.update' && m.state.seq === 12);
      assert.equal(client.closed, false);
      assert.equal(client.has((m) => m.type === 'error' && m.fatal), false);
    }
    sessions[0]!.ws.close();
    await sessions[0]!.waitClose();
    assert.equal(h.hub.listBindings(deviceId)[0]?.connected, true);
    desktop.send({ type: 'desktop.revoke', bindingId: mobile.bindingId });
    for (const client of sessions.slice(1)) {
      await client.wait((m) => m.type === 'revoked');
      assert.equal(await client.waitClose(), 4003);
    }
    assert.equal(h.hub.listBindings(deviceId).length, 0);
  });

  it('拒绝过期绑定凭证', async () => {
    const store = new Store(':memory:');
    const past = Date.now() - 60_000;
    const hub = new Hub({
      store,
      publicBaseUrl: 'http://localhost:9999',
      now: () => past,
    });
    const { deviceId, deviceToken } = hub.registerDevice('PC');
    store.createPairing('hash', deviceId, past - 1);

    // 直接验证过期判定：消费时 expires_at <= now 应失败
    assert.equal(store.consumePairing('hash', past), false);

    hub.shutdown();
    store.close();
    void deviceToken;
  });

  it('重新生成二维码使旧凭证失效', async () => {
    const { client: desktop } = await connectDesktop(h);
    const firstCode = await requestPairing(h, desktop);
    const secondCode = await requestPairing(h, desktop);

    assert.notEqual(firstCode, secondCode);

    const client = await h.connect();
    client.send({
      type: 'mobile.bind',
      protocolVersion: PROTOCOL_VERSION,
      pairingCode: firstCode,
      clientName: 'iPhone',
    });
    const err = await client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    // 旧凭证已失效，应报过期或无效
    assert.ok(err.code === 'PAIRING_EXPIRED' || err.code === 'INVALID_TOKEN');
  });

  it('移动端凭长期凭证重新握手', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);
    mobile.client.ws.close();

    const reconnected = await h.connect();
    reconnected.send({
      type: 'mobile.hello',
      protocolVersion: PROTOCOL_VERSION,
      bindingToken: mobile.bindingToken,
    });
    const ack = await reconnected.wait((m) => m.type === 'hello.ack');
    assert.equal(ack.type, 'hello.ack');
    assert.equal(ack.role, 'mobile');
  });

  it('拒绝无效的长期绑定凭证', async () => {
    const client = await h.connect();
    client.send({
      type: 'mobile.hello',
      protocolVersion: PROTOCOL_VERSION,
      bindingToken: 'completely-invalid-token',
    });
    const err = await client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'INVALID_TOKEN');
  });
});

describe('指令转发与安全边界', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  const token = 'a'.repeat(32);
  const queue = { token, currentId: '51', currentIndex: 30, canPlay: true, total: 31 };
  const item = { id: '51', title: '曲目', artist: '歌手', album: '专辑', duration: 90.5 };
  const page = { token, offset: 30, total: 31, items: [item] };
  const playing = makeState(1, {
    queue, status: 'playing', player: { id: 'cloudmusic', name: '网易云音乐' },
    track: { title: item.title, artist: item.artist, album: item.album, coverId: null },
  });

  it('预定位只转发有能力的实时队列，独立于点歌，按连接释放', async () => {
    const { client: pc } = await connectDesktop(h);
    const { client: phone } = await bindMobile(h, await requestPairing(h, pc));
    const { client: other } = await bindMobile(h, await requestPairing(h, pc));
    const hint = { type: 'mobile.queue.preview', queueToken: token, issuedAt: Date.now(), index: 10 };
    pc.send({ type: 'desktop.state', state: { ...playing, queue: { ...queue, canPreview: true } } });
    await phone.wait(m => m.type === 'state.update');
    phone.send({ ...hint, index: 31 });
    phone.send({ ...hint, issuedAt: 1 });
    phone.send(hint);
    const target = await pc.wait(m => m.type === 'queue.preview');
    assert.ok(target.type === 'queue.preview' && target.index === 10 && target.queueToken === token);
    assert.equal(pc.has(m => m.type === 'command.relay'), false);
    other.send({ ...hint, index: null });
    other.send(validCommand('confirmed', 'playQueueItem', { queueToken: token, queueItemId: '1' }));
    await pc.wait(m => m.type === 'command.relay');
    assert.equal(pc.messages.filter(m => m.type === 'queue.preview').length, 1);
    assert.equal(phone.has(m => m.type === 'command.dispatched'), false);
    phone.send({ type: 'mobile.unbind' });
    await pc.wait(m => m.type === 'queue.preview' && m.index === null);
    assert.equal(other.has(m => m.type === 'queue.preview'), false);
  });

  it('队列页只交给发起绑定，拒绝冲突 ID、错页、伪造和重复回执', async () => {
    const { client: pc } = await connectDesktop(h);
    const { client: phone } = await bindMobile(h, await requestPairing(h, pc));
    const { client: second } = await bindMobile(h, await requestPairing(h, pc));
    pc.send({ type: 'desktop.state', state: playing });
    const update = await phone.wait(m => m.type === 'state.update');
    assert.equal(update.type, 'state.update');
    assert.deepEqual(update.state.queue, queue);
    const request = validCommand('read', 'getQueue', { queueToken: token, queueOffset: 30 });
    phone.send(request);
    const relay = await pc.wait(m => m.type === 'command.relay');
    assert.equal(relay.type, 'command.relay');
    assert.deepEqual(relay.command, request.command);
    second.send(request);
    await second.wait(m => m.type === 'error' && m.code === 'INVALID_COMMAND');

    const result = { commandId: 'read', ok: true, executedAt: Date.now(), queue: page };
    for (const patch of [{ commandId: 'never' }, { queue: undefined },
      { queue: { ...page, token: 'b'.repeat(32) } },
      { queue: { ...page, items: [{ ...item, id: '52' }] } },
      { queue: { ...page, offset: 0, items: Array.from({ length: 30 }, (_, i) => ({ ...item, id: String(i + 1) })) } },
      {}, {}]) pc.send({ type: 'desktop.command.result', result: { ...result, ...patch } });

    pc.send({ type: 'desktop.state', state: { ...playing, seq: 2 } });
    for (const client of [phone, second])
      await client.wait(m => m.type === 'state.update' && m.state.seq === 2);
    assert.deepEqual(phone.messages.filter(m => m.type === 'command.result'), [{ type: 'command.result', result }]);
    assert.equal(second.has(m => m.type === 'command.result'), false);
  });

  it('队列已失效、页码越界或不可点播时不转发，点歌结果不能夹带歌单', async () => {
    const { client: pc } = await connectDesktop(h);
    const { client: phone } = await bindMobile(h, await requestPairing(h, pc));
    const play = { queueToken: token, queueItemId: '1' };
    pc.send({ type: 'desktop.state', state: { ...playing, queue: { ...queue, canPlay: false } } });
    await phone.wait(m => m.type === 'state.update');
    for (const request of [
      validCommand('readonly', 'playQueueItem', play),
      validCommand('over', 'getQueue', { queueToken: token, queueOffset: 60 }),
      validCommand('stale', 'getQueue', { queueToken: 'b'.repeat(32), queueOffset: 0 }),
    ]) {
      phone.send(request);
      await phone.wait(m => m.type === 'command.result' && m.result.commandId === request.command.commandId && !m.result.ok);
    }
    pc.send({ type: 'desktop.state', state: { ...playing, seq: 2 } });
    await phone.wait(m => m.type === 'state.update' && m.state.seq === 2);
    const request = validCommand('play', 'playQueueItem', play);
    phone.send(request);
    const relay = await pc.wait(m => m.type === 'command.relay');
    assert.equal(relay.type, 'command.relay');
    assert.deepEqual(relay.command, request.command);
    const result = { commandId: 'play', ok: true, executedAt: Date.now() };
    pc.send({ type: 'desktop.command.result', result: { ...result, queue: page } });
    pc.send({ type: 'desktop.command.result', result });
    const reply = await phone.wait(m => m.type === 'command.result' && m.result.commandId === 'play');
    assert.deepEqual(reply, { type: 'command.result', result });
  });

  it('插播只对支持的队列转发一次，接受队列变更后的真实回执', async () => {
    const { client: pc } = await connectDesktop(h);
    const { client: phone } = await bindMobile(h, await requestPairing(h, pc));
    const insert = (id: string, queueItemId = '1', queueToken = token) =>
      validCommand(id, 'insertQueueItem', { queueToken, queueItemId });
    pc.send({ type: 'desktop.state', state: playing });
    await phone.wait(m => m.type === 'state.update');
    phone.send(insert('legacy'));
    await phone.wait(m => m.type === 'command.result' && m.result.commandId === 'legacy' && !m.result.ok);
    const enabled = { ...queue, canInsert: true };
    pc.send({ type: 'desktop.state', state: { ...playing, seq: 2, queue: enabled } });
    const update = await phone.wait(m => m.type === 'state.update' && m.state.seq === 2);
    assert.equal(update.type, 'state.update');
    assert.deepEqual(update.state.queue, enabled);
    for (const request of [insert('same', queue.currentId), insert('old', '1', 'b'.repeat(32))]) {
      phone.send(request);
      await phone.wait(m => m.type === 'command.result' && m.result.commandId === request.command.commandId && !m.result.ok);
    }
    const request = insert('insert');
    phone.send(request);
    const relay = await pc.wait(m => m.type === 'command.relay');
    assert.equal(relay.type, 'command.relay');
    assert.deepEqual(relay.command, request.command);
    phone.send(request);
    await phone.wait(m => m.type === 'error' && m.code === 'INVALID_COMMAND');
    pc.send({ type: 'desktop.state', state: { ...playing, seq: 3,
      queue: { ...enabled, currentId: '1', token: 'b'.repeat(32) } } });
    const result = { commandId: 'insert', ok: true, executedAt: Date.now() };
    pc.send({ type: 'desktop.command.result', result });
    const reply = await phone.wait(m => m.type === 'command.result' && m.result.commandId === 'insert');
    assert.deepEqual(reply, { type: 'command.result', result });
    assert.equal(pc.messages.filter(m => m.type === 'command.relay').length, 1);
  });

  it('透传可跳转曲目标识和目标秒数，拒绝缺失标识的跳转', async () => {
    const { client: desktop } = await connectDesktop(h);
    const mobile = await bindMobile(h, await requestPairing(h, desktop));
    const seekToken = '0123456789abcdef0123456789abcdef';
    const state = makeState(1, { status: 'playing', position: 20.5, duration: 180, seekToken });
    state.capabilities.seek = true;
    desktop.send({ type: 'desktop.state', state });
    const update = await mobile.client.wait(m => m.type === 'state.update');
    assert.equal(update.type, 'state.update');
    assert.equal(update.state.seekToken, seekToken);
    mobile.client.send(validCommand('invalid-seek', 'seek', { position: 0 }));
    const error = await mobile.client.wait(m => m.type === 'error');
    assert.equal(error.type, 'error');
    assert.equal(error.code, 'INVALID_COMMAND');
    const request = validCommand('valid-seek', 'seek', { position: 0, seekToken });
    mobile.client.send(request);
    const relay = await desktop.wait(m => m.type === 'command.relay');
    assert.equal(relay.type, 'command.relay');
    assert.deepEqual(relay.command, request.command);
  });

  it('循环与随机目标参数原样转发，真实模式状态回传', async () => {
    const { client: desktop } = await connectDesktop(h);
    const mobile = await bindMobile(h, await requestPairing(h, desktop));
    mobile.client.send(validCommand('repeat-one', 'setRepeatMode', { repeatMode: 'one' }));
    const repeat = await desktop.wait(m => m.type === 'command.relay' && m.command.commandId === 'repeat-one');
    assert.equal(repeat.type, 'command.relay');
    assert.equal(repeat.command.repeatMode, 'one');
    mobile.client.send(validCommand('shuffle-on', 'setShuffle', { shuffleEnabled: true }));
    const shuffle = await desktop.wait(m => m.type === 'command.relay' && m.command.commandId === 'shuffle-on');
    assert.equal(shuffle.type, 'command.relay');
    assert.equal(shuffle.command.shuffleEnabled, true);
    const state = makeState(1, { repeatMode: 'one', shuffleEnabled: true });
    state.capabilities.repeatMode = true;
    state.capabilities.shuffle = true;
    desktop.send({ type: 'desktop.state', state });
    const update = await mobile.client.wait(m => m.type === 'state.update' && m.state.repeatMode === 'one');
    assert.equal(update.type, 'state.update');
    assert.equal(update.state.shuffleEnabled, true);
    assert.equal(update.state.capabilities.repeatMode, true);
  });

  it('高清封面大于旧 64 KiB 消息限制时仍可入库，普通大消息被拒绝', async () => {
    const { client: desktop } = await connectDesktop(h);
    const bytes = Buffer.alloc(140 * 1024, 42);
    desktop.send({ type: 'desktop.cover', coverId: 'test-hd-cover', mimeType: 'image/jpeg', data: bytes.toString('base64') });
    desktop.send({ type: 'desktop.bindings.list' }); // 同一连接有序处理后确认。
    await desktop.wait(m => m.type === 'bindings.list');
    assert.equal(h.store.hasCover('test-hd-cover'), true);
    desktop.send({ type: 'desktop.bindings.list', extra: 'x'.repeat(65 * 1024) });
    const error = await desktop.wait(m => m.type === 'error');
    assert.equal(error.type, 'error');
    assert.equal(error.code, 'INVALID_COMMAND');
  });

  it('指令成功转发到桌面端并回执', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    mobile.client.send(validCommand('cmd-1', 'next'));

    const relay = await desktop.wait((m) => m.type === 'command.relay');
    assert.equal(relay.type, 'command.relay');
    assert.equal(relay.command.commandId, 'cmd-1');
    assert.equal(relay.command.name, 'next');

    const dispatched = await mobile.client.wait((m) => m.type === 'command.dispatched');
    assert.equal(dispatched.type, 'command.dispatched');
  });

  it('拒绝未知指令名', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    mobile.client.send(validCommand('cmd-bad', 'shutdown'));
    const err = await mobile.client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'INVALID_COMMAND');
    assert.equal(desktop.has((m) => m.type === 'command.relay'), false);
  });

  it('拒绝 volume 越界', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    mobile.client.send(validCommand('cmd-vol', 'setVolume', { volume: 999 }));
    const err = await mobile.client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'INVALID_COMMAND');
  });

  it('拒绝过期的指令时间戳（防重放）', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    mobile.client.send({
      type: 'mobile.command',
      command: { commandId: 'old', name: 'next', issuedAt: Date.now() - 120_000 },
    });
    const err = await mobile.client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'COMMAND_EXPIRED');
  });

  it('拒绝重复的 commandId', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    mobile.client.send(validCommand('dup-1', 'next'));
    await desktop.wait((m) => m.type === 'command.relay');

    mobile.client.send(validCommand('dup-1', 'next'));
    const err = await mobile.client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'INVALID_COMMAND');
  });

  it('设备离线时拒绝指令', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    desktop.ws.close();
    await new Promise((r) => setTimeout(r, 100));

    mobile.client.send(validCommand('cmd-offline', 'next'));
    const err = await mobile.client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'DEVICE_OFFLINE');
  });

  it('移动端无法控制其他设备', async () => {
    // 设备 A 与其移动端
    const a = await connectDesktop(h, 'PC-A');
    const codeA = await requestPairing(h, a.client);
    const mobileA = await bindMobile(h, codeA, 'Phone-A');

    // 设备 B
    const b = await connectDesktop(h, 'PC-B');

    mobileA.client.send(validCommand('cross-1', 'next'));

    const relay = await a.client.wait((m) => m.type === 'command.relay');
    assert.equal(relay.type, 'command.relay');
    // 设备 B 不应收到任何指令
    assert.equal(b.client.has((m) => m.type === 'command.relay'), false);
  });
});

describe('授权撤销', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('桌面端撤销授权后，已建立连接上的新指令被拒绝', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    // 撤销前指令正常
    mobile.client.send(validCommand('before-revoke', 'next'));
    await desktop.wait((m) => m.type === 'command.relay');

    // 桌面端撤销
    desktop.send({ type: 'desktop.revoke', bindingId: mobile.bindingId });
    await mobile.client.wait((m) => m.type === 'revoked');
    await mobile.client.waitClose();

    // 撤销后，即使重连也必须被拒绝
    const reconnected = await h.connect();
    reconnected.send({
      type: 'mobile.hello',
      protocolVersion: PROTOCOL_VERSION,
      bindingToken: mobile.bindingToken,
    });
    const err = await reconnected.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'BINDING_REVOKED');
  });

  it('移动端主动解绑后凭证失效', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    mobile.client.send({ type: 'mobile.unbind' });
    await mobile.client.wait((m) => m.type === 'revoked');

    const reconnected = await h.connect();
    reconnected.send({
      type: 'mobile.hello',
      protocolVersion: PROTOCOL_VERSION,
      bindingToken: mobile.bindingToken,
    });
    const err = await reconnected.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'BINDING_REVOKED');
  });

  it('撤销一个绑定不影响同设备的其他绑定', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code1 = await requestPairing(h, desktop);
    const mobile1 = await bindMobile(h, code1, 'Phone-1');
    const code2 = await requestPairing(h, desktop);
    const mobile2 = await bindMobile(h, code2, 'Phone-2');

    desktop.send({ type: 'desktop.revoke', bindingId: mobile1.bindingId });
    await mobile1.client.wait((m) => m.type === 'revoked');

    // 第二个移动端仍可正常下发指令
    const from = desktop.cursor;
    mobile2.client.send(validCommand('still-works', 'next'));
    const relay = await desktop.wait((m) => m.type === 'command.relay', 2000, from);
    assert.equal(relay.type, 'command.relay');
  });

  it('重复撤销返回错误而不影响状态', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    desktop.send({ type: 'desktop.revoke', bindingId: mobile.bindingId });
    await mobile.client.wait((m) => m.type === 'revoked');

    desktop.send({ type: 'desktop.revoke', bindingId: mobile.bindingId });
    const err = await desktop.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
    assert.equal(err.code, 'INVALID_COMMAND');
  });
});

describe('状态同步与在线状态', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('桌面端上报状态后转发给全部绑定移动端', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code1 = await requestPairing(h, desktop);
    const mobile1 = await bindMobile(h, code1, 'Phone-1');
    const code2 = await requestPairing(h, desktop);
    const mobile2 = await bindMobile(h, code2, 'Phone-2');

    const from1 = mobile1.client.cursor;
    const from2 = mobile2.client.cursor;
    const state = makeState(1, { status: 'playing', volume: 42 });
    desktop.send({ type: 'desktop.state', state });

    for (const [client, from] of [
      [mobile1.client, from1],
      [mobile2.client, from2],
    ] as const) {
      const update = await client.wait((msg) => msg.type === 'state.update', 2000, from);
      assert.equal(update.type, 'state.update');
      assert.equal(update.state.volume, 42);
    }
  });

  it('丢弃乱序的旧状态快照', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    const from = mobile.client.cursor;
    desktop.send({ type: 'desktop.state', state: makeState(5, { volume: 50 }) });
    await mobile.client.wait((m) => m.type === 'state.update', 2000, from);

    // seq 更小的旧快照应被丢弃
    desktop.send({ type: 'desktop.state', state: makeState(3, { volume: 10 }) });
    await new Promise((r) => setTimeout(r, 200));

    const updates = mobile.client.messages.slice(from).filter((m) => m.type === 'state.update');
    assert.equal(updates.length, 1);
    const first = updates[0];
    assert.equal(first?.type, 'state.update');
    if (first?.type === 'state.update') assert.equal(first.state.volume, 50);
  });

  it('桌面端重启后 seq 重置仍能上报状态（回归：状态曾被永久丢弃）', async () => {
    const { client: desktop, deviceId, deviceToken } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    // 旧进程上报到较高的 seq
    const from = mobile.client.cursor;
    desktop.send({ type: 'desktop.state', state: makeState(100, { volume: 40 }) });
    await mobile.client.wait((m) => m.type === 'state.update', 2000, from);

    // 模拟客户端重启：旧连接断开，新进程的 seq 从 0 重新计数
    desktop.ws.close();
    await new Promise((r) => setTimeout(r, 100));

    const restarted = await h.connect();
    restarted.send({
      type: 'desktop.hello',
      protocolVersion: PROTOCOL_VERSION,
      deviceId,
      deviceToken,
      clientVersion: '0.1.0-test',
      deviceName: 'TestPC',
    });
    await restarted.wait((m) => m.type === 'hello.ack');

    // 新连接的首帧 seq 远小于旧进程，仍必须转发给移动端
    const after = mobile.client.cursor;
    restarted.send({ type: 'desktop.state', state: makeState(1, { volume: 55 }) });
    const update = await mobile.client.wait((m) => m.type === 'state.update', 2000, after);
    assert.equal(update.type, 'state.update');
    if (update.type === 'state.update') assert.equal(update.state.volume, 55);
  });

  it('转发 seq 相同但内容已变化的状态（回归：指令执行后的真实状态曾被丢弃）', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    const from = mobile.client.cursor;
    desktop.send({ type: 'desktop.state', state: makeState(7, { status: 'playing' }) });
    await mobile.client.wait((m) => m.type === 'state.update', 2000, from);

    // 同 seq 但状态已变：桌面端在指令执行后立即重读上报，必须转发
    desktop.send({ type: 'desktop.state', state: makeState(7, { status: 'paused' }) });
    const changed = await mobile.client.wait(
      (m) => m.type === 'state.update' && m.state.status === 'paused',
      2000,
      from,
    );
    assert.equal(changed.type, 'state.update');
    assert.equal(changed.state.status, 'paused');
  });

  it('桌面端离线时通知移动端', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    await mobile.client.wait((m) => m.type === 'presence.update' && m.online === true);

    desktop.ws.close();
    const offline = await mobile.client.wait((m) => m.type === 'presence.update' && m.online === false);
    assert.equal(offline.type, 'presence.update');
    assert.equal(offline.online, false);
  });

  it('绑定后立即收到当前状态与在线情况', async () => {
    const { client: desktop } = await connectDesktop(h);
    desktop.send({ type: 'desktop.state', state: makeState(1, { volume: 77 }) });
    await new Promise((r) => setTimeout(r, 100));

    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    const state = await mobile.client.wait((m) => m.type === 'state.update');
    assert.equal(state.type, 'state.update');
    assert.equal(state.state.volume, 77);

    const presence = await mobile.client.wait((m) => m.type === 'presence.update');
    assert.equal(presence.type, 'presence.update');
    assert.equal(presence.online, true);
  });

  it('指令执行结果转发给移动端', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    mobile.client.send(validCommand('cmd-result', 'playPause'));
    await desktop.wait((m) => m.type === 'command.relay');

    desktop.send({
      type: 'desktop.command.result',
      result: { commandId: 'cmd-result', ok: true, executedAt: Date.now() },
    });

    const result = await mobile.client.wait((m) => m.type === 'command.result');
    assert.equal(result.type, 'command.result');
    assert.equal(result.result.ok, true);
  });
});

describe('绑定列表查询', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('桌面端查询返回已绑定移动端列表', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    await bindMobile(h, code, 'My-iPhone');

    const from = desktop.cursor;
    desktop.send({ type: 'desktop.bindings.list' });
    const msg = await desktop.wait((m) => m.type === 'bindings.list', 2000, from);

    assert.equal(msg.type, 'bindings.list');
    if (msg.type !== 'bindings.list') return;
    assert.equal(msg.bindings.length, 1);
    const first = msg.bindings[0];
    assert.equal(first?.clientName, 'My-iPhone');
    assert.equal(first?.connected, true);
    assert.ok(typeof first?.bindingId === 'string' && first.bindingId.length > 0);
    assert.ok(typeof first?.boundAt === 'number');
  });

  it('无绑定时返回空列表', async () => {
    const { client: desktop } = await connectDesktop(h);

    const from = desktop.cursor;
    desktop.send({ type: 'desktop.bindings.list' });
    const msg = await desktop.wait((m) => m.type === 'bindings.list', 2000, from);

    assert.equal(msg.type, 'bindings.list');
    if (msg.type !== 'bindings.list') return;
    assert.equal(msg.bindings.length, 0);
  });

  it('仅返回本设备的绑定，不跨设备泄露', async () => {
    const { client: desktopA } = await connectDesktop(h);
    const codeA = await requestPairing(h, desktopA);
    await bindMobile(h, codeA, 'Phone-A');

    const { client: desktopB } = await connectDesktop(h);
    const from = desktopB.cursor;
    desktopB.send({ type: 'desktop.bindings.list' });
    const msg = await desktopB.wait((m) => m.type === 'bindings.list', 2000, from);

    assert.equal(msg.type, 'bindings.list');
    if (msg.type !== 'bindings.list') return;
    assert.equal(msg.bindings.length, 0, '设备 B 不应看到设备 A 的绑定');
  });

  it('移动端不能查询绑定列表', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    const from = mobile.client.cursor;
    mobile.client.send({ type: 'desktop.bindings.list' });
    const err = await mobile.client.wait((m) => m.type === 'error', 2000, from);

    assert.equal(err.type, 'error');
    if (err.type !== 'error') return;
    assert.equal(err.code, 'NOT_AUTHENTICATED');
  });

  it('撤销后列表不再包含该绑定', async () => {
    const { client: desktop } = await connectDesktop(h);
    const code = await requestPairing(h, desktop);
    const mobile = await bindMobile(h, code);

    const listFrom = desktop.cursor;
    desktop.send({ type: 'desktop.bindings.list' });
    const before = await desktop.wait((m) => m.type === 'bindings.list', 2000, listFrom);
    assert.equal(before.type, 'bindings.list');
    if (before.type !== 'bindings.list') return;
    const bindingId = before.bindings[0]?.bindingId;
    assert.ok(bindingId);

    desktop.send({ type: 'desktop.revoke', bindingId });
    await mobile.client.wait((m) => m.type === 'revoked');

    const from = desktop.cursor;
    desktop.send({ type: 'desktop.bindings.list' });
    const after = await desktop.wait((m) => m.type === 'bindings.list', 2000, from);
    assert.equal(after.type, 'bindings.list');
    if (after.type !== 'bindings.list') return;
    assert.equal(after.bindings.length, 0);
  });
});

describe('协议健壮性', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await createHarness();
  });
  afterEach(async () => {
    await h.close();
  });

  it('拒绝非法 JSON', async () => {
    const client = await h.connect();
    client.ws.send('{not valid json');
    const err = await client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
  });

  it('拒绝未知消息类型', async () => {
    const client = await h.connect();
    client.send({ type: 'admin.shutdown' });
    const err = await client.wait((m) => m.type === 'error');
    assert.equal(err.type, 'error');
  });

  it('忽略过期的 pong', async () => {
    const { client } = await connectDesktop(h);
    client.send({ type: 'pong', ts: 1 });
    // 不应导致连接关闭或报错
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(client.closed, false);
  });
});
