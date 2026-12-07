/**
 * 验证真实 Windows 客户端的端到端行为。
 *
 * 关键约束：不能另开探测连接以真实设备身份握手——
 * 服务端规定同一设备仅保留最新一条连接，探测端会把真实客户端顶掉，
 * 导致指令无法送达。本脚本因此只作为移动端，绑定码由客户端界面生成后手动传入。
 *
 * 用法：
 *   node test/verify-real-client.mjs <绑定码>
 *
 * 绑定码获取方式：在客户端「设备管理」页点击「生成二维码」，复制显示的绑定码。
 */

import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, WS_SUBPROTOCOL } from '@nmrc/protocol';

const BASE = 'http://127.0.0.1:8787';
const WS_URL = 'ws://127.0.0.1:8787/ws';
const log = (...a) => console.log(...a);

const pairingCode = process.argv[2];
if (!pairingCode) {
  console.error('用法: node verify-real-client.mjs <绑定码>');
  console.error('绑定码获取：在客户端「设备管理」页点击「生成二维码」');
  process.exit(1);
}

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
  wait(pred, ms = 8000, from = 0) {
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

// ---- 绑定真实客户端 ----
const mobile = await connect();
mobile.send({
  type: 'mobile.bind',
  protocolVersion: PROTOCOL_VERSION,
  pairingCode,
  clientName: 'Verify-Phone',
});
const bound = await mobile.wait((m) => m.type === 'bind.success');
log('[1] 绑定成功, 设备:', bound.deviceName);

const presence = await mobile.wait((m) => m.type === 'presence.update', 3000);
log('[2] 客户端在线:', presence.online);
if (!presence.online) {
  log('    客户端未在线，无法继续指令测试');
  process.exit(1);
}

// ---- 读取真实状态 ----
const stateMsg = await mobile.wait((m) => m.type === 'state.update', 10000);
const s = stateMsg.state;
log('[3] 真实客户端上报状态:');
log('    播放器:', s.player?.name ?? '(无)');
log('    状态:', s.status);
log('    曲目:', s.track?.title ?? '(无)', '-', s.track?.artist ?? '(无)');
log('    专辑:', s.track?.album ?? '(未上报)');
log('    封面ID:', s.track?.coverId ?? '(无)');
log('    音量:', s.volume, '静音:', s.muted);
log('    能力:', JSON.stringify(s.capabilities));

// ---- 指令测试：播放暂停 ----
// 以「状态值变化」而非 seq 递增作为确认依据：
// 桌面端轮询也会推进 seq，按 seq 判断会误取轮询产生的快照。
const from2 = mobile.cursor;
const cmdId = `verify-${Date.now()}`;
const t0 = Date.now();
mobile.send({ type: 'mobile.command', command: { commandId: cmdId, name: 'playPause', issuedAt: Date.now() } });
log('[4] 已下发 playPause');

const result = await mobile.wait((m) => m.type === 'command.result', 5000, from2);
log('[5] 执行结果: ok =', result.result.ok, result.result.error ?? '');

const expected = s.status === 'playing' ? 'paused' : 'playing';
const after = await mobile.wait(
  (m) => m.type === 'state.update' && m.state.status === expected,
  8000,
  from2,
);
log(`[6] 状态更新: ${s.status} -> ${after.state.status}，端到端耗时 ${Date.now() - t0} ms`);

// ---- 恢复原状态 ----
const from3 = mobile.cursor;
mobile.send({
  type: 'mobile.command',
  command: { commandId: `${cmdId}-r`, name: 'playPause', issuedAt: Date.now() },
});
await mobile.wait((m) => m.type === 'command.result', 5000, from3);
const restored = await mobile.wait(
  (m) => m.type === 'state.update' && m.state.status === s.status,
  8000,
  from3,
);
log('[7] 已恢复为:', restored.state.status);

// ---- 封面读取 ----
if (s.track?.coverId) {
  const cover = await fetch(`${BASE}/api/cover/${s.track.coverId}`);
  const buf = await cover.arrayBuffer();
  log('[8] 封面读取:', cover.status, cover.headers.get('content-type'), `${buf.byteLength} 字节`);
} else {
  log('[8] 无封面可读');
}

log('\n=== 真实客户端验证完成 ===');
mobile.ws.close();
process.exit(0);
