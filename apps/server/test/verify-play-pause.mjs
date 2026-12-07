/**
 * 验证 play / pause 指令的精确语义（真实客户端 + 真实播放器）。
 *
 * 背景：这两个指令曾被实现为「播放/暂停」切换键，导致暂停态下发 pause
 * 反而开始播放。本脚本断言：
 * 1. 暂停态下发 play → 变为播放
 * 2. 播放态重复下发 play → 仍为播放（不得反向暂停）
 * 3. 播放态下发 pause → 变为暂停
 * 4. 暂停态重复下发 pause → 仍为暂停（不得反向播放）
 * 每步同时校验 command.result.ok，失败原因如实输出。
 *
 * 用法：node test/verify-play-pause.mjs <绑定码> [ws地址]
 */

import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, WS_SUBPROTOCOL } from '@nmrc/protocol';

const pairingCode = process.argv[2];
const wsUrl = process.argv[3] ?? 'ws://127.0.0.1:8787/ws';

if (!pairingCode) {
  console.error('用法: node verify-play-pause.mjs <绑定码> [ws地址]');
  process.exit(1);
}

const log = (...args) => console.log(...args);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
        if (index >= w.from && w.pred(m)) {
          w.resolve(m);
          return false;
        }
        return true;
      });
    });
  }

  send(m) {
    this.ws.send(JSON.stringify(m));
  }

  get cursor() {
    return this.messages.length;
  }

  wait(pred, ms = 8000, from = 0) {
    const hit = this.messages.slice(from).find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout')), ms);
      this.waiters.push({
        pred,
        from,
        resolve: (m) => {
          clearTimeout(t);
          resolve(m);
        },
      });
    });
  }
}

const ws = new WebSocket(wsUrl, WS_SUBPROTOCOL);
await new Promise((resolve, reject) => {
  ws.on('open', resolve);
  ws.on('error', reject);
});
const mobile = new Client(ws);

mobile.send({
  type: 'mobile.bind',
  protocolVersion: PROTOCOL_VERSION,
  pairingCode,
  clientName: 'Verify-PlayPause',
});
const bound = await mobile.wait((m) => m.type === 'bind.success');
log(`[绑定] 成功，设备：${bound.deviceName}`);

const presence = await mobile.wait((m) => m.type === 'presence.update', 5000);
if (!presence.online) {
  log('[环境] 客户端不在线，终止');
  process.exit(1);
}

/** 主动请求一次真实状态快照。 */
async function snapshot() {
  const from = mobile.cursor;
  mobile.send({ type: 'mobile.state.request' });
  const msg = await mobile.wait((m) => m.type === 'state.update', 8000, from);
  return msg.state;
}

/** 下发指令并等待其执行结果。 */
async function command(name) {
  const commandId = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const from = mobile.cursor;
  mobile.send({
    type: 'mobile.command',
    command: { commandId, name, issuedAt: Date.now() },
  });

  let result = null;
  try {
    const msg = await mobile.wait(
      (m) => m.type === 'command.result' && m.result.commandId === commandId,
      8000,
      from,
    );
    result = msg.result;
  } catch {
    result = { commandId, ok: false, error: '未收到执行结果' };
  }
  return { commandId, result, from };
}

/** 等待状态变为指定值。 */
async function waitStatus(status, from, ms = 8000) {
  const msg = await mobile.wait(
    (m) => m.type === 'state.update' && m.state.status === status,
    ms,
    from,
  );
  return msg.state;
}

const failures = [];

function record(label, ok, detail) {
  log(`  ${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(label);
}

// ---- 准备：确保处于暂停态 ----
let state = await snapshot();
if (state.status === 'playing') {
  const { from } = await command('pause');
  try {
    state = await waitStatus('paused', from);
  } catch {
    log('[准备] 无法暂停，终止');
    process.exit(1);
  }
}
log(`[准备] 起始状态：${state.status} / ${state.track?.title ?? '无曲目'}`);

// ---- 1. 暂停态下发 play ----
{
  const t0 = Date.now();
  const { result, from } = await command('play');
  const resultOk = result.ok === true;
  let becamePlaying = false;
  let elapsed = 0;
  try {
    await waitStatus('playing', from);
    becamePlaying = true;
    elapsed = Date.now() - t0;
  } catch {
    // 保持 false
  }
  record('暂停态下发 play 变为播放', resultOk && becamePlaying,
    `ok=${result.ok} 耗时=${becamePlaying ? `${elapsed}ms` : '未变化'}${result.error ? ` 错误=${result.error}` : ''}`);
}

// ---- 2. 播放态重复下发 play（不得反向暂停） ----
{
  const { result } = await command('play');
  await sleep(1500);
  const after = await snapshot();
  record('播放态重复下发 play 仍为播放', result.ok === true && after.status === 'playing',
    `ok=${result.ok} 实际=${after.status}`);
}

// ---- 3. 播放态下发 pause ----
{
  const t0 = Date.now();
  const { result, from } = await command('pause');
  let becamePaused = false;
  let elapsed = 0;
  try {
    await waitStatus('paused', from);
    becamePaused = true;
    elapsed = Date.now() - t0;
  } catch {
    // 保持 false
  }
  record('播放态下发 pause 变为暂停', result.ok === true && becamePaused,
    `ok=${result.ok} 耗时=${becamePaused ? `${elapsed}ms` : '未变化'}${result.error ? ` 错误=${result.error}` : ''}`);
}

// ---- 4. 暂停态重复下发 pause（不得反向播放） ----
{
  const { result } = await command('pause');
  await sleep(1500);
  const after = await snapshot();
  record('暂停态重复下发 pause 仍为暂停', result.ok === true && after.status === 'paused',
    `ok=${result.ok} 实际=${after.status}`);
}

log('');
if (failures.length === 0) {
  log('=== play / pause 精确语义验证通过 ===');
  ws.close();
  process.exit(0);
}

log(`=== 未通过 ${failures.length} 项：${failures.join('、')} ===`);
ws.close();
process.exit(1);
