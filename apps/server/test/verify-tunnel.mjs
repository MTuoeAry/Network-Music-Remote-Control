/**
 * 跨网络链路验证：通过公网隧道完成绑定与指令下发。
 *
 * 验证要点：
 * - WebSocket 能否穿透隧道（wss）
 * - 绑定、状态同步、指令下发与回传是否正常
 * - 指令到收到实机真实状态的耗时（验收目标 1 秒内）
 *
 * 用法：node test/verify-tunnel.mjs <隧道域名> <绑定码>
 *   例：node test/verify-tunnel.mjs lincoln-electronic-van-specify.trycloudflare.com ABC123
 */

import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, WS_SUBPROTOCOL } from '@nmrc/protocol';

const host = process.argv[2];
const pairingCode = process.argv[3];

if (!host || !pairingCode) {
  console.error('用法: node verify-tunnel.mjs <隧道域名> <绑定码>');
  process.exit(1);
}

const BASE = `https://${host}`;
const WS_URL = `wss://${host}/ws`;
const log = (...a) => console.log(...a);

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
  wait(pred, ms = 15000, from = 0) {
    const hit = this.messages.slice(from).find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout')), ms);
      this.waiters.push({ pred, from, resolve: (m) => { clearTimeout(t); res(m); } });
    });
  }
}

const t0 = Date.now();
const ws = new WebSocket(WS_URL, WS_SUBPROTOCOL);
await new Promise((r, j) => {
  ws.on('open', r);
  ws.on('error', (e) => j(new Error(`WebSocket 连接失败: ${e.message}`)));
});
log(`[1] 公网 WebSocket 连接成功，耗时 ${Date.now() - t0} ms`);

const mobile = new Client(ws);
mobile.send({
  type: 'mobile.bind',
  protocolVersion: PROTOCOL_VERSION,
  pairingCode,
  clientName: 'Tunnel-Verify',
});

const bound = await mobile.wait((m) => m.type === 'bind.success');
log('[2] 跨网绑定成功, 设备:', bound.deviceName);

const presence = await mobile.wait((m) => m.type === 'presence.update');
log('[3] 客户端在线:', presence.online);
if (!presence.online) {
  log('    客户端未在线，终止');
  process.exit(1);
}

const stateMsg = await mobile.wait((m) => m.type === 'state.update');
const s = stateMsg.state;
log('[4] 收到真实状态:', s.player?.name ?? '(无)', '/', s.track?.title ?? '(无)', '/', s.status);

// 指令测试
const from = mobile.cursor;
const cmdId = `tunnel-${Date.now()}`;
const tCmd = Date.now();
mobile.send({
  type: 'mobile.command',
  command: { commandId: cmdId, name: 'playPause', issuedAt: Date.now() },
});
log('[5] 已下发 playPause');

const result = await mobile.wait((m) => m.type === 'command.result', 15000, from);
log('[6] 执行结果: ok =', result.result.ok, result.result.error ?? '');

const expected = s.status === 'playing' ? 'paused' : 'playing';
const after = await mobile.wait(
  (m) => m.type === 'state.update' && m.state.status === expected,
  15000,
  from,
);
const elapsed = Date.now() - tCmd;
log(`[7] 状态更新: ${s.status} -> ${after.state.status}`);
log(`    指令发出到收到实机真实状态: ${elapsed} ms`);
log(`    验收目标（1 秒内）: ${elapsed <= 1000 ? '达标' : '未达标'}`);

// 恢复
const from2 = mobile.cursor;
mobile.send({
  type: 'mobile.command',
  command: { commandId: `${cmdId}-r`, name: 'playPause', issuedAt: Date.now() },
});
await mobile.wait((m) => m.type === 'command.result', 15000, from2);
await mobile.wait((m) => m.type === 'state.update' && m.state.status === s.status, 15000, from2);
log('[8] 已恢复为:', s.status);

// 封面
if (s.track?.coverId) {
  const tCover = Date.now();
  const cover = await fetch(`${BASE}/api/cover/${s.track.coverId}`);
  const buf = await cover.arrayBuffer();
  log(`[9] 封面读取: ${cover.status} ${cover.headers.get('content-type')} ${buf.byteLength} 字节，耗时 ${Date.now() - tCover} ms`);
}

log('\n=== 跨网络链路验证完成 ===');
ws.close();
process.exit(0);
