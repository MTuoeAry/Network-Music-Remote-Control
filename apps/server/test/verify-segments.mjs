/**
 * 指令分段耗时测量（真实客户端 + 真实播放器）。
 *
 * 把「手机发出指令 → 手机看到真实状态」拆成四段：
 *   total      手机自己测量：发送 → 收到首个内容变化的状态
 *   phoneNet   手机↔服务端网络往返（total - 服务端 stateMs，两端各占一部分）
 *   stateMs    服务端收到指令 → 收到首个内容变化的状态（服务端时钟，覆盖转发+桌面+回传）
 *   execMs     桌面端播放器接口调用耗时
 *   changeMs   桌面端收到指令 → 首次检测到状态变化（含播放器回写）
 *
 * 所有分段都是各自设备的本地耗时，不做跨设备时间戳相减，避免时钟偏差。
 *
 * 用法：node test/verify-segments.mjs <绑定码> [轮数] [ws地址]
 */

import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, WS_SUBPROTOCOL } from '@nmrc/protocol';

const pairingCode = process.argv[2];
const rounds = Number.parseInt(process.argv[3] ?? '8', 10);
const wsUrl = process.argv[4] ?? 'ws://127.0.0.1:8787/ws';

if (!pairingCode) {
  console.error('用法: node verify-segments.mjs <绑定码> [轮数] [ws地址]');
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
  clientName: 'Segment-Test',
});
await mobile.wait((m) => m.type === 'bind.success');
const first = await mobile.wait((m) => m.type === 'state.update');
log(`已绑定，当前状态：${first.state.status} / ${first.state.track?.title ?? '无曲目'}`);

async function snapshot() {
  const from = mobile.cursor;
  mobile.send({ type: 'mobile.state.request' });
  const msg = await mobile.wait((m) => m.type === 'state.update', 8000, from);
  return msg.state;
}

/** 下发一条指令并测量手机侧总耗时，同时收集服务端/桌面端分段。 */
async function measure(name, expectedStatus) {
  const commandId = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const from = mobile.cursor;

  const t0 = Date.now();
  mobile.send({
    type: 'mobile.command',
    command: { commandId, name, issuedAt: t0 },
  });

  const stateMsg = await mobile.wait(
    (m) => m.type === 'state.update' && m.state.status === expectedStatus,
    10_000,
    from,
  );
  const total = Date.now() - t0;

  let timing = null;
  try {
    const msg = await mobile.wait(
      (m) => m.type === 'command.timing' && m.timing.commandId === commandId,
      3000,
      from,
    );
    timing = msg.timing;
  } catch {
    // 未收到分段数据时仍保留手机侧总耗时
  }

  return { total, stateArrived: Boolean(stateMsg), timing };
}

const rows = [];
let baseline = await snapshot();
log(`基线：${baseline.status}\n`);

for (let i = 0; i < rounds; i++) {
  // 交替 pause / play，保证每次都产生真实状态变化
  const name = baseline.status === 'playing' ? 'pause' : 'play';
  const expected = name === 'pause' ? 'paused' : 'playing';

  const r = await measure(name, expected);
  const t = r.timing;
  const phoneNet = t ? Math.max(0, r.total - (t.stateMs ?? 0)) : null;

  rows.push({ name, ...r, phoneNet });

  log(
    `[${name}#${i + 1}] total=${r.total}ms` +
      (t
        ? ` | 服务端 state=${t.stateMs ?? '-'}ms relay=${t.relayMs}ms result=${t.resultMs}ms` +
          ` | 桌面 exec=${t.execMs ?? '-'}ms change=${t.changeMs ?? '-'}ms` +
          ` | 手机网络≈${phoneNet}ms`
        : ' | 未收到分段数据'),
  );

  baseline = await snapshot();
  await sleep(300);
}

ws.close();

function avg(values) {
  const list = values.filter((v) => typeof v === 'number');
  if (list.length === 0) return null;
  return Math.round(list.reduce((a, b) => a + b, 0) / list.length);
}

const totals = rows.map((r) => r.total);
const stateMs = rows.map((r) => r.timing?.stateMs ?? null);
const execMs = rows.map((r) => r.timing?.execMs ?? null);
const changeMs = rows.map((r) => r.timing?.changeMs ?? null);
const phoneNet = rows.map((r) => r.phoneNet);

log('\n========== 汇总 ==========');
log(`轮数: ${rows.length}，收到分段数据: ${stateMs.filter((v) => v !== null).length}`);
log(`手机总耗时   avg=${avg(totals)}ms  max=${Math.max(...totals)}ms`);
log(`服务端 state avg=${avg(stateMs)}ms`);
log(`桌面 exec    avg=${avg(execMs)}ms`);
log(`桌面 change  avg=${avg(changeMs)}ms（含播放器回写）`);
log(`手机网络     avg=${avg(phoneNet)}ms`);

const avgChange = avg(changeMs);
const avgNet = avg(phoneNet);
if (avgChange !== null && avgNet !== null) {
  log(
    `\n主要耗时：${avgChange >= avgNet ? '桌面/播放器回写' : '手机↔服务端网络'}` +
      `（change ${avgChange}ms vs 网络 ${avgNet}ms）`,
  );
}

process.exit(rows.some((r) => r.timing) ? 0 : 1);
