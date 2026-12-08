/**
 * 稳定性测试：经公网隧道对每类指令各测 N 次，统计成功率与耗时。
 *
 * 验收要求（产品需求第八节）：
 * 对暂停、切歌和音量调节各测试 20 次，首版目标为每项至少 19 次
 * 从发出指令到收到与实机一致的状态更新用时不超过 1 秒
 * （以收到 Windows 实机真实确认的新播放状态为准）。
 *
 * 判定依据：必须收到桌面端上报的真实状态变化，不接受乐观更新。
 *
 * 用法：
 *   node test/stability-test.mjs <隧道域名> <绑定码> [次数]
 *   node test/stability-test.mjs ws://127.0.0.1:8787/ws <绑定码> [次数]   # 本机对照
 *
 * 传入完整 ws/wss 地址时直接使用，否则按 wss://<域名>/ws 拼装。
 */

import { WebSocket } from 'ws';
import { PROTOCOL_VERSION, WS_SUBPROTOCOL } from '@nmrc/protocol';

const host = process.argv[2];
const pairingCode = process.argv[3];
const rounds = Number.parseInt(process.argv[4] ?? '20', 10);

if (!host || !pairingCode) {
  console.error('用法: node stability-test.mjs <隧道域名|ws地址> <绑定码> [次数]');
  process.exit(1);
}

const WS_URL = /^wss?:\/\//.test(host) ? host : `wss://${host}/ws`;
const log = (...a) => console.log(...a);
const TARGET_MS = 1000;

class Client {
  constructor(ws) {
    this.ws = ws;
    this.messages = [];
    this.waiters = [];
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      // 必须回应服务端心跳：不回应会在 50 秒后被判定超时并断开，
      // 长测中被误判为「隧道断连」。ping 不计入消息序列。
      if (m.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: m.ts }));
        return;
      }
      const index = this.messages.length;
      this.messages.push(m);
      this.waiters = this.waiters.filter((w) => {
        // 必须满足起始位置约束，否则先前已到达的旧消息会命中新的等待
        if (index >= w.from && w.pred(m)) {
          w.resolve(m);
          return false;
        }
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

const ws = new WebSocket(WS_URL, WS_SUBPROTOCOL);
await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
const mobile = new Client(ws);

mobile.send({
  type: 'mobile.bind',
  protocolVersion: PROTOCOL_VERSION,
  pairingCode,
  clientName: 'Stability-Test',
});
await mobile.wait((m) => m.type === 'bind.success');
const presence = await mobile.wait((m) => m.type === 'presence.update');
if (!presence.online) {
  log('客户端未在线，终止');
  process.exit(1);
}

let current = (await mobile.wait((m) => m.type === 'state.update')).state;
log(`绑定成功，当前: ${current.player?.name} / ${current.track?.title} / ${current.status}`);
log(`开始稳定性测试，每项 ${rounds} 次，目标 ${TARGET_MS} ms 内\n`);

/** 测试前的系统音量，结束时需恢复：本测试会反复调音量。 */
const initialVolume = current.volume;

const results = {};

async function runCase(name, issue, expect, prepare) {
  const times = [];
  let ok = 0;
  let fail = 0;
  let timeout = 0;

  for (let i = 1; i <= rounds; i++) {
    // 每轮开始前主动请求状态同步作为基准，避免上一轮失败导致基准错乱。
    const baseFrom = mobile.cursor;
    mobile.send({ type: 'mobile.state.request' });
    let baseline;
    try {
      baseline = await mobile.wait((m) => m.type === 'state.update', 8000, baseFrom);
    } catch (e) {
      log(`  [${name}#${i}] 基准获取失败: ${e.message}，收到消息类型: ${JSON.stringify(mobile.messages.slice(baseFrom).map((m) => m.type))}`);
      timeout++;
      fail++;
      continue;
    }

    // 关键：基准必须固定为本次快照的副本。
    // 若直接引用可变变量 current，回调执行时它可能已被更新，导致条件永远不成立。
    let base = baseline.state;
    current = base;

    // 可选准备步骤：把播放器置于可测起始状态。准备阶段的耗时不计入验收。
    if (prepare) {
      const ready = await prepare(base, i);
      if (!ready) {
        fail++;
        log(`  [${name}#${i}] 准备阶段失败：无法进入起始状态`);
        continue;
      }
      base = ready;
      current = ready;
    }

    const from = mobile.cursor;
    const cmdId = `stab-${name}-${i}-${Date.now()}`;
    const t0 = Date.now();

    mobile.send({ type: 'mobile.command', command: { commandId: cmdId, ...issue(base), issuedAt: Date.now() } });

    try {
      const matched = await mobile.wait((m) => m.type === 'state.update' && expect(m.state, base), 8000, from);
      const elapsed = Date.now() - t0;
      times.push(elapsed);
      if (elapsed <= TARGET_MS) ok++;
      else fail++;
      current = matched.state;
      log(`  [${name}#${i}] ${elapsed} ms`);
    } catch (e) {
      timeout++;
      fail++;
      const got = mobile.messages.slice(from).filter((m) => m.type === 'state.update').map((m) => m.state.status + '/' + (m.state.track?.title ?? '') + '/v' + m.state.volume);
      log(`  [${name}#${i}] 失败: ${e.message}，基准=${base.status}/${base.track?.title ?? ''}/v${base.volume}，收到=${JSON.stringify(got)}`);
    }

    // 留出间隔，避免连续注入被合并
    await new Promise((r) => setTimeout(r, 800));
  }

  const sorted = [...times].sort((a, b) => a - b);
  const avg = times.length ? Math.round(times.reduce((a, b) => a + b, 0) / times.length) : 0;
  const p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95) - 1] ?? sorted[sorted.length - 1] : 0;
  const max = sorted.length ? sorted[sorted.length - 1] : 0;

  results[name] = { rounds, ok, fail, timeout, avg, p95, max, pass: ok >= rounds - 1 };

  log(`【${name}】${rounds} 次`);
  log(`  ${TARGET_MS}ms 内成功: ${ok}/${rounds}，失败: ${fail}（其中超时 ${timeout}）`);
  log(`  耗时 avg=${avg}ms p95=${p95}ms max=${max}ms`);
  log(`  验收（至少 ${rounds - 1} 次达标）: ${ok >= rounds - 1 ? '通过' : '未通过'}\n`);
}

// 1. 暂停（验收要求测「暂停」20 次）
// 每轮先把播放器带回播放中（准备阶段不计时），再测量暂停指令到实机状态回传的耗时。
// 注意：反向的「恢复播放」不在验收口径内——网易云恢复播放后 SMTC 状态更新约 1.5 秒，
// 属播放器侧延迟，无法通过中转链路优化，另行记录不混入本项统计。
await runCase(
  'pause',
  // 与手机界面一致：明确下发 pause，而不是切换键。
  // 切换键要等播放器处理媒体键，回写慢（实测 650–1170ms）。
  () => ({ name: 'pause' }),
  (st) => st.status === 'paused',
  async (base, i) => {
    if (base.status === 'playing') return base;
    const from = mobile.cursor;
    mobile.send({
      type: 'mobile.command',
      command: {
        commandId: `prep-${i}-${Date.now()}`,
        name: 'play',
        issuedAt: Date.now(),
      },
    });
    try {
      const resumed = await mobile.wait(
        (m) => m.type === 'state.update' && m.state.status === 'playing',
        8000,
        from,
      );
      if (resumed.state.status !== 'playing') return null;

      // 等待播放器真正进入稳定播放：刚恢复播放时网易云仍在内核缓冲，
      // 此窗口内下发暂停，SMTC 状态回写可达 2.6 秒（播放器侧延迟）。
      // 真实使用场景是「正在播放中暂停」，故先让状态稳定再计时。
      await new Promise((r) => setTimeout(r, 1500));

      const settledFrom = mobile.cursor;
      mobile.send({ type: 'mobile.state.request' });
      const settled = await mobile.wait((m) => m.type === 'state.update', 8000, settledFrom);
      return settled.state.status === 'playing' ? settled.state : null;
    } catch {
      return null;
    }
  },
);

// 2. 下一首（曲目变化）
await runCase(
  'next',
  () => ({ name: 'next' }),
  (st, base) => (st.track?.title ?? '') !== (base.track?.title ?? ''),
);

// 3. 音量调节（严格限制在 0–2，避免打扰）
// 项目所有者要求：调试期间系统音量不得超过 2。
// 同时不能以「当前值 ±6」为基准——状态回传有延迟时基准会落后，反复叠加会把
// 系统音量一路拉到底（实测从 65 掉到 1）。改用固定绝对目标，并在结束时恢复。
const VOLUME_CEILING = 2;
const clampVolume = (v) => Math.max(0, Math.min(VOLUME_CEILING, Math.round(v)));
// 首轮必须选与当前音量不同的目标，否则不会有状态变化可等（会误判超时）
const volumeTargets =
  clampVolume(initialVolume) >= VOLUME_CEILING ? [0, VOLUME_CEILING] : [VOLUME_CEILING, 0];

let volumeToggle = 0;
await runCase(
  'volume',
  () => {
    const target = volumeTargets[volumeToggle % 2];
    volumeToggle++;
    return { name: 'setVolume', volume: target };
  },
  (st, base) => st.volume !== base.volume,
);

// 恢复测试前的系统音量（同样不超过上限），避免留下副作用
const restoreVolume = clampVolume(initialVolume);
mobile.send({
  type: 'mobile.command',
  command: {
    commandId: `restore-${Date.now()}`,
    name: 'setVolume',
    volume: restoreVolume,
    issuedAt: Date.now(),
  },
});
await new Promise((r) => setTimeout(r, 1500));
log(`已恢复系统音量：${restoreVolume}（上限 ${VOLUME_CEILING}）\n`);

log('========== 汇总 ==========');
let allPass = true;
for (const [name, r] of Object.entries(results)) {
  log(`${name}: ${r.ok}/${r.rounds} 达标, avg=${r.avg}ms, p95=${r.p95}ms, max=${r.max}ms → ${r.pass ? '通过' : '未通过'}`);
  if (!r.pass) allPass = false;
}
log(`\n总体: ${allPass ? '全部通过' : '存在未通过项'}`);

ws.close();
process.exit(allPass ? 0 : 1);
