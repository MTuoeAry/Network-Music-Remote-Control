/**
 * 定时暂停端到端验证（真实客户端 + 真实播放器）。
 *
 * 断言：
 * 1. 下发 setSleepTimer 后，状态里出现剩余秒数（约 60 秒）；
 * 2. 到点后播放真实暂停，且剩余时间归零（null）；
 * 3. 设定 5 分钟后取消，剩余时间立即变回 null。
 *
 * 用法：node test/verify-sleep-timer.mjs <绑定码> [ws地址]
 */

import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, WS_SUBPROTOCOL } from '@nmrc/protocol';

const pairingCode = process.argv[2];
const wsUrl = process.argv[3] ?? 'ws://127.0.0.1:8787/ws';
if (!pairingCode) {
  console.error('用法: node verify-sleep-timer.mjs <绑定码> [ws地址]');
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
  clientName: 'SleepTimer-Test',
});
await mobile.wait((m) => m.type === 'bind.success');
const first = await mobile.wait((m) => m.type === 'state.update');
log(`已绑定，当前：${first.state.status} / ${first.state.track?.title ?? '无曲目'}`);

async function snapshot() {
  const from = mobile.cursor;
  mobile.send({ type: 'mobile.state.request' });
  const msg = await mobile.wait((m) => m.type === 'state.update', 8000, from);
  return msg.state;
}

async function command(name, minutes) {
  const commandId = `${name}-${Date.now()}`;
  const from = mobile.cursor;
  mobile.send({
    type: 'mobile.command',
    command: { commandId, name, ...(minutes === undefined ? {} : { minutes }), issuedAt: Date.now() },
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
    result = { ok: false, error: '未收到执行结果' };
  }
  return { commandId, result, from };
}

const failures = [];
function record(label, ok, detail) {
  log(`  ${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(label);
}

// 确保处于播放状态，才能观察到「到点暂停」
let state = await snapshot();
if (state.status !== 'playing') {
  const { from } = await command('play');
  state = await mobile.wait((m) => m.type === 'state.update' && m.state.status === 'playing', 8000, from)
    .then((m) => m.state)
    .catch(() => state);
}
log(`起始状态：${state.status}`);

// 1. 设定 1 分钟
{
  const { result, from } = await command('setSleepTimer', 1);
  let remaining = null;
  try {
    const msg = await mobile.wait(
      (m) => m.type === 'state.update' && typeof m.state.sleepTimerRemainingSec === 'number',
      5000,
      from,
    );
    remaining = msg.state.sleepTimerRemainingSec;
  } catch {
    // 保持 null
  }
  record('设定 1 分钟后状态出现剩余时间', result.ok === true && remaining !== null && remaining <= 60,
    `ok=${result.ok} remaining=${remaining}`);
}

// 2. 等到点自动暂停（最多 75 秒）
{
  const t0 = Date.now();
  let paused = false;
  let last = null;
  while (Date.now() - t0 < 75_000) {
    await sleep(3000);
    last = await snapshot();
    if (last.status === 'paused') {
      paused = true;
      break;
    }
  }
  record('到点后真实暂停', paused, `等待 ${Math.round((Date.now() - t0) / 1000)}s，实际=${last?.status}`);
  record('暂停后剩余时间归零', last?.sleepTimerRemainingSec === null,
    `remaining=${last?.sleepTimerRemainingSec}`);
}

// 3. 设定 5 分钟后取消
{
  const { result } = await command('setSleepTimer', 5);
  await sleep(500);
  const withTimer = await snapshot();
  const { result: cancelResult } = await command('cancelSleepTimer');
  await sleep(500);
  const afterCancel = await snapshot();

  record('设定 5 分钟生效', result.ok === true && (withTimer.sleepTimerRemainingSec ?? 0) > 250,
    `remaining=${withTimer.sleepTimerRemainingSec}`);
  record('取消后剩余时间清空', cancelResult.ok === true && afterCancel.sleepTimerRemainingSec === null,
    `ok=${cancelResult.ok} remaining=${afterCancel.sleepTimerRemainingSec}`);
}

ws.close();
if (failures.length === 0) {
  log('\n=== 定时暂停验证通过 ===');
  process.exit(0);
}
log(`\n=== 未通过 ${failures.length} 项：${failures.join('、')} ===`);
process.exit(1);
