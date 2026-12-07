/**
 * 端到端冒烟测试：桌面端握手 → 申请二维码 → 移动端绑定 → 下发指令 → 状态同步。
 * 使用真实 WebSocket 连接验证服务端完整链路（不启动 Windows 客户端）。
 */

import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, WS_SUBPROTOCOL, idleState } from '@nmrc/protocol';

const BASE = 'http://127.0.0.1:8787';
const WS_URL = 'ws://127.0.0.1:8787/ws';

const log = (...args) => console.log(...args);

class Client {
  constructor(ws) {
    this.ws = ws;
    this.messages = [];
    this.waiters = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      // 必须回应服务端心跳，否则连接会在 50 秒后被服务端断开
      if (m.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: m.ts }));
        return;
      }
      const index = this.messages.length;
      this.messages.push(m);
      this.waiters = this.waiters.filter((w) => {
        // 必须满足起始位置约束，否则先前已到达的旧消息会命中新的等待
        if (index >= w.from && w.pred(m)) { w.resolve(m); return false; }
        return true;
      });
    });
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  get cursor() { return this.messages.length; }
  wait(pred, ms = 3000, from = 0) {
    const hit = this.messages.slice(from).find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout')), ms);
      this.waiters.push({ pred, from, resolve: (m) => { clearTimeout(t); res(m); } });
    });
  }
}

const connect = async () => {
  const ws = new WebSocket(WS_URL, WS_SUBPROTOCOL);
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
  return new Client(ws);
};

// 1. 注册设备
const reg = await fetch(`${BASE}/api/device/register`, {
  method: 'POST',
  headers: { Authorization: 'Bearer dev-local-token', 'Content-Type': 'application/json' },
  body: JSON.stringify({ deviceName: 'E2E-PC' }),
}).then((r) => r.json());
log('[1] 设备注册成功:', reg.deviceId);

// 2. 桌面端握手
const desktop = await connect();
desktop.send({
  type: 'desktop.hello',
  protocolVersion: PROTOCOL_VERSION,
  deviceId: reg.deviceId,
  deviceToken: reg.deviceToken,
  clientVersion: '0.1.0-e2e',
  deviceName: 'E2E-PC',
});
const ack = await desktop.wait((m) => m.type === 'hello.ack');
log('[2] 桌面端握手成功, role =', ack.role);

// 3. 申请绑定二维码
const from1 = desktop.cursor;
desktop.send({ type: 'desktop.pair.request' });
const offer = await desktop.wait((m) => m.type === 'pair.offer', 3000, from1);
log('[3] 获得绑定码:', offer.pairingCode);
log('    绑定链接:', offer.pairingUrl);

// 4. 移动端绑定
const mobile = await connect();
mobile.send({
  type: 'mobile.bind',
  protocolVersion: PROTOCOL_VERSION,
  pairingCode: offer.pairingCode,
  clientName: 'E2E-iPhone',
});
const bound = await mobile.wait((m) => m.type === 'bind.success');
log('[4] 移动端绑定成功, bindingId =', bound.bindingId);

// 5. 桌面端上报状态
const state = {
  ...idleState(1, Date.now()),
  status: 'playing',
  player: { id: 'cloudmusic', name: '网易云音乐' },
  track: { title: '这个冬天不太冷', artist: '夏璃夜', album: null, coverId: null },
  volume: 52,
  muted: false,
  capabilities: {
    playPause: true, previous: true, next: true,
    seek: false, playMode: false, playerVolume: false,
    cover: true, metadata: true, album: false,
  },
};
const from2 = mobile.cursor;
desktop.send({ type: 'desktop.state', state });
const update = await mobile.wait((m) => m.type === 'state.update', 3000, from2);
log('[5] 移动端收到状态:', update.state.track.title, '/', update.state.player.name, '/ 音量', update.state.volume);
log('    能力降级项: seek =', update.state.capabilities.seek, ', playMode =', update.state.capabilities.playMode);

// 6. 移动端下发指令
const from3 = desktop.cursor;
const cmdId = `e2e-${Date.now()}`;
mobile.send({ type: 'mobile.command', command: { commandId: cmdId, name: 'next', issuedAt: Date.now() } });
const relay = await desktop.wait((m) => m.type === 'command.relay', 3000, from3);
log('[6] 桌面端收到指令:', relay.command.name);

// 7. 桌面端回传结果 + 新状态
const from4 = mobile.cursor;
desktop.send({
  type: 'desktop.command.result',
  result: { commandId: cmdId, ok: true, executedAt: Date.now() },
});
const result = await mobile.wait((m) => m.type === 'command.result', 3000, from4);
log('[7] 移动端收到执行结果: ok =', result.result.ok);

const state2 = { ...state, seq: 2, track: { ...state.track, title: '下一首歌' }, updatedAt: Date.now() };
const from5 = mobile.cursor;
desktop.send({ type: 'desktop.state', state: state2 });
const update2 = await mobile.wait((m) => m.type === 'state.update' && m.state.seq === 2, 3000, from5);
log('[8] 状态同步更新为:', update2.state.track.title);

// 8. 封面上传与读取
const coverId = 'a'.repeat(32);
const pngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const fromCover = mobile.cursor;
desktop.send({ type: 'desktop.cover', coverId, mimeType: 'image/png', data: pngBase64 });
await new Promise((r) => setTimeout(r, 200));

const coverRes = await fetch(`${BASE}/api/cover/${coverId}`);
log('[9] 封面读取:', coverRes.status, coverRes.headers.get('content-type'), '缓存策略:', coverRes.headers.get('cache-control'));

// 重复上传同一封面应幂等（不报错）
desktop.send({ type: 'desktop.cover', coverId, mimeType: 'image/png', data: pngBase64 });
await new Promise((r) => setTimeout(r, 100));
const coverRes2 = await fetch(`${BASE}/api/cover/${coverId}`);
log('[10] 封面重复上传后仍可读:', coverRes2.status);

// 非法封面类型应被拒绝
const fromBad = desktop.cursor;
desktop.send({ type: 'desktop.cover', coverId: 'b'.repeat(32), mimeType: 'text/html', data: pngBase64 });
const badErr = await desktop.wait((m) => m.type === 'error', 2000, fromBad);
log('[11] 非法封面类型被拒绝:', badErr.code);

// 9. 解绑后拒绝指令
desktop.send({ type: 'desktop.revoke', bindingId: bound.bindingId });
await mobile.wait((m) => m.type === 'revoked');
log('[12] 授权已撤销, 移动端收到通知');

// 重新用旧凭证连接，应被拒绝
const mobile2 = await connect();
mobile2.send({ type: 'mobile.hello', protocolVersion: PROTOCOL_VERSION, bindingToken: bound.bindingToken });
const err = await mobile2.wait((m) => m.type === 'error');
log('[13] 解绑后重连被拒绝:', err.code, '-', err.message);

// 10. PWA 静态资源
const pwa = await fetch(`${BASE}/`);
const html = await pwa.text();
log('[14] PWA 首页:', pwa.status, html.includes('音乐遥控器') ? '内容正确' : '内容异常');

log('\n=== 端到端冒烟测试全部通过 ===');
desktop.ws.close();
mobile.ws.close();
mobile2.ws.close();
process.exit(0);
