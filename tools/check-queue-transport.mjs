/**
 * 手机端播放队列通信测试。先构建 @nmrc/protocol，再运行 node tools/check-queue-transport.mjs。
 * 只替换浏览器环境、计时与消息来源，复用真实的 RemoteClient 和双向协议校验。
 */
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { NO_CAPABILITIES, QUEUE_PAGE_SIZE, parseClientMessage } from '@nmrc/protocol';

const vite = await createServer({
  configFile: false, server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
const { RemoteClient } = await vite.ssrLoadModule('/apps/web/src/remote.ts').finally(() => vite.close());

const token = '1'.repeat(32);
const otherToken = '2'.repeat(32);
const total = QUEUE_PAGE_SIZE + 1;
const song = n => ({ id: String(n), title: '曲目' + n, artist: '歌手', album: '专辑', duration: 199.75 });
const page = offset => ({
  token, total, offset,
  items: Array.from({ length: Math.min(QUEUE_PAGE_SIZE, total - offset) }, (_, i) => song(offset + i + 1)),
});

function fixture() {
  const sent = [];
  const timers = new Map();
  const socket = {
    readyState: WebSocket.OPEN,
    send(text) {
      if (JSON.parse(text).type !== 'mobile.command') return;
      const result = parseClientMessage(text);
      assert.equal(result.ok, true, result.error);
      sent.push(result.value.command);
    },
    close() { this.onclose?.(); },
  };
  Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  let visibilityChanged;
  globalThis.document = { hidden: false, cookie: '', addEventListener(type, handler) {
    if (type === 'visibilitychange') visibilityChanged = handler;
  } };
  const hide = hidden => { document.hidden = hidden; visibilityChanged(); };
  globalThis.window = {
    __nmrcEarlySocket: socket,
    location: new URL('https://remote.invalid/#access=queue_transport_fixture'),
    addEventListener() {}, setInterval() {}, clearInterval() {},
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  };
  const fire = ms => {
    const fn = [...timers.keys()].find(fn => timers.get(fn) === ms);
    assert.ok(fn, '缺少定时器 ' + ms);
    timers.delete(fn);
    fn();
  };
  const client = new RemoteClient(window.location.origin, true);
  const state = () => client.getState();
  const receive = data => socket.onmessage({ data: JSON.stringify(data) });
  const reply = (command, args = {}) => receive({
    type: 'command.result', result: { commandId: command.commandId, ok: true, executedAt: Date.now(), ...args },
  });
  const snapshot = (seq, n, status = 'playing', queue = {}, epoch = 1, playerId = 'cloudmusic') => receive({
    type: 'state.update', epoch, state: {
      seq, status, updatedAt: Date.now(), volume: 60, muted: false, position: 6, duration: 199.75,
      player: playerId ? { id: playerId, name: '测试播放器' } : null,
      track: n === null ? null : { ...song(n), coverId: null },
      capabilities: NO_CAPABILITIES,
      queue: queue === null ? null : { token, currentId: String(n), currentIndex: n - 1, total, canPlay: true, ...queue },
    },
  });

  client.connect();
  receive({ type: 'hello.ack', role: 'mobile', serverTime: Date.now(), heartbeatIntervalMs: 25_000 });
  receive({ type: 'presence.update', deviceId: 'fixture', online: true });
  snapshot(1, 1);
  assert.equal(state().playback.queue.token, token);
  return { client, socket, sent, timers, fire, receive, reply, snapshot, state, hide };
}

it('短暂切到后台后沿用活跃连接，保留队列位置和进行中的分页', () => {
  const { client, socket, sent, state, hide } = fixture();
  try {
    client.getQueue(token, 0);
    hide(true);
    hide(false);
    assert.equal(state().link, 'online');
    assert.equal(state().queueLoading, true);
    assert.ok(state().playback.queue);
    assert.equal(sent.length, 1);
    assert.equal(socket.readyState, WebSocket.OPEN);
  } finally { client.destroy(); }
});

it('锁屏五分钟后仍标记为打开的失活连接应立即更换，不允许用旧曲目和队列操作', () => {
  const { client, socket, sent, state, hide, snapshot } = fixture();
  const now = Date.now;
  const replacement = { ...socket };
  let closed = 0;
  socket.close = () => { closed++; }; // 系统已挂起时，浏览器可能迟迟不通知关闭
  try {
    hide(true);
    window.__nmrcEarlySocket = replacement;
    Date.now = () => now() + 300_000;
    hide(false);
    assert.equal(closed, 1, '切回前台后应立即丢弃旧连接');
    assert.equal(state().link, 'reconnecting');
    assert.equal(state().playback?.queue ?? null, null);
    client.playQueueItem(token, '2');
    assert.equal(sent.length, 0);
    const message = data => replacement.onmessage({ data: JSON.stringify(data) });
    message({ type: 'hello.ack', role: 'mobile', serverTime: Date.now(), heartbeatIntervalMs: 25_000 });
    message({ type: 'presence.update', deviceId: 'fixture', online: true });
    assert.equal(state().playback, null, '仅握手和在线通知不能重新启用上一首歌的控制');
    // 旧连接迟到的消息和 close 都不能污染新连接。
    snapshot(2, 2);
    socket.onclose();
    assert.equal(state().playback, null);
    assert.equal(state().link, 'online');
    message({ type: 'state.update', epoch: 1, state: {
      seq: 3, status: 'playing', updatedAt: Date.now(), volume: 60, muted: false,
      player: { id: 'cloudmusic', name: '测试播放器' }, track: { ...song(3), coverId: null },
      capabilities: NO_CAPABILITIES, position: 4, duration: 200,
      queue: { token, currentId: '3', currentIndex: 2, total, canPlay: true },
    } });
    assert.equal(state().playback.queue.currentId, '3');
    client.playQueueItem(token, '4');
    assert.deepEqual(sent.map(c => c.queueItemId), ['4']);
  } finally {
    Date.now = now;
    client.destroy();
  }
});

it('局域网浏览器缺少 randomUUID 时仍可分页和控制，回执按各自的指令编号匹配', () => {
  const { client, sent, state, reply } = fixture();
  const original = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  try {
    Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: undefined });
    client.getQueue(token, 0);
    client.sendCommand('pause');
    assert.deepEqual(sent.map(c => c.name), ['getQueue', 'pause']);
    assert.notEqual(sent[0].commandId, sent[1].commandId);
    reply(sent[0], { queue: page(0) });
    assert.deepEqual(state().queuePage, page(0));
    assert.equal(state().pending.commandId, sent[1].commandId);
  } finally {
    if (original) Object.defineProperty(crypto, 'randomUUID', original);
    else delete crypto.randomUUID;
    client.destroy();
  }
});

it('分页独立于播放控制，忽略过期、非法和重复的请求', () => {
  const { client, sent, state, reply } = fixture();
  client.getQueue(otherToken, 0);
  for (const offset of [-1, 1, 0.5, NaN, total]) client.getQueue(token, offset);
  assert.equal(sent.length, 0);
  client.getQueue(token, 0);
  client.getQueue(token, 0);
  assert.equal(sent.length, 1);
  assert.equal(state().pending, null);
  client.sendCommand('pause');
  client.getQueue(token, QUEUE_PAGE_SIZE);
  assert.deepEqual(sent.map(c => c.name), ['getQueue', 'pause', 'getQueue']);
  reply(sent[0], { ok: false, error: '旧请求' });
  assert.equal(state().queueLoading, true);
  assert.equal(state().error, null);
  reply(sent[2], { queue: page(QUEUE_PAGE_SIZE) });
  assert.deepEqual(state().queuePage, page(QUEUE_PAGE_SIZE));
  assert.equal(state().pending.commandId, sent[1].commandId);
  client.destroy();
});

it('错页、版本不符、缺页、读取超时均可重试，迟到的结果不会覆盖重试', () => {
  const { client, sent, reply, state, fire } = fixture();
  const wrongOrder = page(0);
  wrongOrder.items.reverse();
  for (const queue of [page(QUEUE_PAGE_SIZE), { ...page(0), token: otherToken }, wrongOrder, undefined]) {
    client.getQueue(token, 0);
    reply(sent.at(-1), { queue });
    assert.ok(state().queueError);
    assert.equal(state().queuePage, null);
    assert.equal(state().queueLoading, false);
  }
  client.getQueue(token, 0);
  const old = sent.at(-1);
  fire(8_000);
  assert.match(state().queueError, /超时/);
  client.getQueue(token, 0);
  reply(old, { queue: page(0) });
  assert.equal(state().queueLoading, true);
  assert.equal(state().queueError, null);
  reply(sent.at(-1), { queue: page(0) });
  assert.deepEqual(state().queuePage, page(0));
  assert.equal(state().queueLoading, false);
  client.destroy();
});

it('先到成功回执时仍需新的目标 ID 播放快照，不推测切歌成功', () => {
  const { client, sent, state, reply, snapshot } = fixture();
  client.playQueueItem(token, '2');
  client.playQueueItem(token, '3');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].queueItemId, '2');
  assert.equal(state().playback.queue.currentId, '1');
  reply(sent[0]);
  snapshot(1, 2);
  assert.equal(state().pending.queueItemId, '2');
  snapshot(2, 3);
  assert.equal(state().pending.queueItemId, '2');
  snapshot(3, 2, 'paused');
  assert.equal(state().pending.queueItemId, '2');
  snapshot(4, 2);
  assert.equal(state().pending, null);
  client.destroy();
});

it('先到目标歌曲状态时仍需本次回执，执行失败会明确提示', () => {
  const { client, sent, state, reply, snapshot } = fixture();
  client.playQueueItem(token, '2');
  snapshot(2, 2);
  assert.equal(state().pending.queueItemId, '2');
  reply(sent[0]);
  assert.equal(state().pending, null);
  client.playQueueItem(token, '3');
  snapshot(3, 3);
  reply(sent[0]);
  assert.equal(state().pending.queueItemId, '3');
  reply(sent[1], { ok: false, error: '执行失败' });
  assert.equal(state().pending, null);
  assert.equal(state().error, '执行失败');
  client.destroy();
});

it('只读队列和非法 ID 不会发起点歌，点歌 25 秒未确认后可以重试', () => {
  const { client, sent, snapshot, state, fire, reply } = fixture();
  snapshot(2, 1, 'playing', { canPlay: false });
  client.playQueueItem(token, '2');
  assert.match(state().error, /仅可查看/);
  snapshot(3, 1);
  client.playQueueItem(otherToken, '2');
  for (const id of ['0', '1', '01', '1'.repeat(20), '2a', 2]) client.playQueueItem(token, id);
  assert.equal(sent.length, 0);
  client.playQueueItem(token, '2');
  snapshot(4, null, 'idle', null);
  fire(25_000);
  assert.equal(state().pending, null);
  assert.match(state().error, /未确认/);
  snapshot(5, 1);
  client.playQueueItem(token, '2');
  reply(sent[0], { ok: false, error: '已过期' });
  assert.equal(state().pending.commandId, sent[1].commandId);
  assert.equal(state().error, null);
  client.destroy();
});

it('曲目可正常切换，队列不变时允许加载同一页，换版本时提示点歌未确认', () => {
  const { client, sent, state, snapshot, reply } = fixture();
  client.getQueue(token, 0);
  snapshot(2, 3);
  reply(sent[0], { queue: page(0) });
  assert.deepEqual(state().queuePage, page(0));
  client.playQueueItem(token, '2');
  snapshot(3, 2, 'playing', { token: otherToken });
  assert.equal(state().pending, null);
  assert.match(state().error, /未确认/);
  client.destroy();
});

it('切歌时短暂丢失队列摘要，保留等待态，匹配的成功回执不能单独确认', () => {
  const { client, sent, state, snapshot, reply } = fixture();
  client.getQueue(token, 0);
  reply(sent[0], { queue: page(0) });
  client.playQueueItem(token, '2');
  snapshot(2, null, 'idle', null, 1, null);
  assert.equal(state().playback.queue, null);
  assert.equal(state().queuePage, null);
  assert.equal(state().pending.queueItemId, '2');
  assert.equal(state().error, null);
  reply(sent[1]);
  snapshot(3, 2, 'playing', null);
  assert.equal(state().pending.queueConfirmed, true);
  snapshot(4, 2, 'paused');
  assert.equal(state().pending.queueItemId, '2');
  snapshot(5, 2);
  assert.equal(state().pending, null);
  assert.equal(state().error, null);
  client.destroy();
});

it('队列恢复后仍要等待同一条点歌指令的真实结果', () => {
  const { client, sent, state, snapshot, reply } = fixture();
  client.playQueueItem(token, '2');
  snapshot(2, null, 'idle', null);
  snapshot(3, 2);
  assert.equal(state().pending.queueItemId, '2');
  reply(sent[0], { ok: false, error: '未能确认点歌' });
  assert.equal(state().pending, null);
  assert.equal(state().error, '未能确认点歌');
  client.destroy();
});

for (const [reason, change] of [
  ['版本变化', snapshot => snapshot(3, 2, 'playing', { token: otherToken })],
  ['总数变化', snapshot => snapshot(3, 2, 'playing', { total: total + 1 })],
  ['切换播放器', snapshot => snapshot(3, 2, 'playing', null, 1, 'other')],
]) {
  it('队列短暂缺失后' + reason + '，回执不得错误确认', () => {
    const { client, sent, state, snapshot, reply } = fixture();
    client.playQueueItem(token, '2');
    snapshot(2, null, 'idle', null);
    assert.equal(state().pending.queueItemId, '2');
    change(snapshot);
    reply(sent[0]);
    assert.equal(state().pending, null);
    assert.match(state().error, /未确认/);
    client.destroy();
  });
}

it('中继拒绝单个分页或点歌请求时，无需等到超时就能重试', () => {
  const { client, state, receive, sent } = fixture();
  const rejection = { type: 'error', fatal: false, code: 'RATE_LIMITED', message: '操作过于频繁' };
  client.getQueue(token, 0);
  receive(rejection);
  assert.equal(state().queueLoading, false);
  assert.equal(state().queueError, rejection.message);
  client.playQueueItem(token, '2');
  receive(rejection);
  assert.equal(state().pending, null);
  assert.equal(state().error, rejection.message);
  client.playQueueItem(token, '2');
  assert.equal(state().pending.commandId, sent[2].commandId);
  client.destroy();
});

for (const [reason, interrupt] of [
  ['队列更新', f => f.snapshot(2, 1, 'playing', { token: otherToken })],
  ['桌面重连', f => f.snapshot(1, 1, 'playing', {}, 2)],
  ['桌面离线', f => f.receive({ type: 'presence.update', deviceId: 'fixture', online: false })],
  ['连接断开', f => f.socket.close()],
  ['授权撤销', f => f.receive({ type: 'revoked', reason: '已撤销' })],
]) {
  it(reason + '后清空分页与点歌等待态，忽略迟到的回执', () => {
    const f = fixture();
    const { client, sent, reply, state, timers } = f;
    client.getQueue(token, 0);
    reply(sent[0], { queue: page(0) });
    client.getQueue(token, QUEUE_PAGE_SIZE);
    client.playQueueItem(token, '2');
    assert.ok(state().pending && state().queuePage && state().queueLoading);
    interrupt(f);
    const before = state();
    reply(sent[1], { queue: page(QUEUE_PAGE_SIZE) });
    reply(sent[2], { ok: false, error: '无关的回执' });
    assert.equal(state(), before);
    assert.equal(state().queueLoading, false);
    assert.equal(state().queuePage, null);
    assert.equal(state().pending, null);
    assert.ok([...timers.values()].every(ms => ms !== 8_000 && ms !== 25_000));
    client.destroy();
  });
}

it('只有电脑显式开放插播时才发送，插播和普通点歌互斥且不会提前改动播放状态', () => {
  const { client, sent, state, snapshot, reply } = fixture();
  client.insertQueueItem(token, '3');
  snapshot(2, 1, 'playing', { canInsert: false });
  client.insertQueueItem(token, '3');
  snapshot(3, 1, 'playing', { canPlay: false, canInsert: true });
  client.insertQueueItem(token, '3');
  snapshot(4, 1, 'playing', { canInsert: true });
  client.insertQueueItem(otherToken, '3');
  for (const id of ['0', '1', '01', '2a', '1'.repeat(20), 2]) client.insertQueueItem(token, id);
  assert.equal(sent.length, 0);
  client.insertQueueItem(token, '3');
  assert.equal(state().playback.queue.currentId, '1');
  assert.equal(state().pending.name, 'insertQueueItem');
  client.playQueueItem(token, '4');
  client.insertQueueItem(token, '4');
  client.sendCommand('next');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].name, 'insertQueueItem');
  assert.equal(sent[0].queueToken, token);
  assert.equal(sent[0].queueItemId, '3');
  reply(sent[0], { ok: false, error: '插播未确认' });
  assert.equal(state().pending, null);
  assert.equal(state().error, '插播未确认');
  client.playQueueItem(token, '2');
  client.insertQueueItem(token, '3');
  assert.equal(sent.length, 2);
  assert.equal(state().pending.name, 'playQueueItem');
  client.destroy();
});

it('插播成功回执先到，允许原曲过渡和短暂无摘要，仅新版队列的目标播放中可确认', () => {
  const { client, sent, state, snapshot, reply } = fixture();
  snapshot(2, 1, 'playing', { canInsert: true });
  client.getQueue(token, 0);
  reply(sent[0], { queue: page(0) });
  client.insertQueueItem(token, '3');
  reply(sent[1]);
  assert.equal(state().pending.queueConfirmed, true);
  snapshot(3, 1, 'playing', { token: otherToken });
  assert.equal(state().pending.queueNextToken, otherToken);
  assert.equal(state().queuePage, null);
  client.getQueue(otherToken, 0);
  const reordered = { ...page(0), token: otherToken };
  [reordered.items[1], reordered.items[2]] = [reordered.items[2], reordered.items[1]];
  reply(sent[2], { queue: reordered });
  assert.deepEqual(state().queuePage, reordered);
  snapshot(4, null, 'idle', null, 1, null);
  snapshot(5, 3, 'playing', null);
  snapshot(6, 3, 'paused', { token: otherToken, currentIndex: 1 });
  assert.equal(state().pending.queueConfirmed, true);
  snapshot(7, 3, 'playing', { token: otherToken, currentIndex: 1 });
  assert.equal(state().pending, null);
  assert.equal(state().error, null);
  client.destroy();
});

for (const nextToken of [token, otherToken]) {
  it('插播状态先到仍等待本次成功回执，队列' + (nextToken === token ? '未换版' : '已换版'), () => {
    const { client, sent, state, snapshot, reply, fire } = fixture();
    snapshot(2, 1, 'playing', { canInsert: true });
    client.insertQueueItem(token, '2');
    fire(25_000);
    assert.equal(state().pending, null);
    assert.match(state().error, /未确认/);
    client.insertQueueItem(token, '2');
    snapshot(3, 2, 'playing', { token: nextToken });
    reply(sent[0]);
    assert.equal(state().pending.commandId, sent[1].commandId);
    reply(sent[1]);
    assert.equal(state().pending, null);
    assert.equal(state().error, null);
    client.destroy();
  });
}

for (const [reason, interrupt] of [
  ['再次换版', f => f.snapshot(4, 3, 'playing', { token: '3'.repeat(32) })],
  ['队列回退', f => f.snapshot(4, 3)],
  ['总数变化', f => f.snapshot(4, 3, 'playing', { token: otherToken, total: total + 1 })],
  ['其他歌曲', f => f.snapshot(4, 4, 'playing', { token: otherToken })],
  ['切换播放器', f => f.snapshot(4, 3, 'playing', null, 1, 'other')],
  ['桌面重连', f => f.snapshot(1, 1, 'playing', {}, 2)],
  ['连接中断', f => f.socket.close()],
  ['授权撤销', f => f.receive({ type: 'revoked', reason: '已撤销' })],
]) {
  it('插播期间' + reason + '使原指令失效，忽略迟到的回执', () => {
    const f = fixture();
    const { client, sent, state, snapshot, reply, timers } = f;
    snapshot(2, 1, 'playing', { canInsert: true });
    client.insertQueueItem(token, '3');
    snapshot(3, 1, 'paused', { token: otherToken });
    assert.equal(state().pending.queueItemId, '3');
    interrupt(f);
    const before = state();
    assert.equal(before.pending, null);
    assert.ok(![...timers.values()].includes(25_000));
    reply(sent[0], { ok: false, error: '迟到的结果' });
    assert.equal(state(), before);
    client.destroy();
  });
}
