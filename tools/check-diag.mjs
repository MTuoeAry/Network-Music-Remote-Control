/**
 * Checks for the opt-in diagnostics panel (?diag=1) and the shared direct-link health criterion.
 *
 * Run from the repository root on Windows x64 with Chrome (override via NMRC_BROWSER):
 *   node tools/check-diag.mjs
 * Part 1 exercises DiagRecorder timing, outcomes, percentiles, retention and privacy without a browser.
 * Part 2 renders the panel against a fake source and verifies LanLink.health / tryCommand share one rule.
 * Part 3 drives the real RemoteClient against a loopback relay fixture: cloud path, receipt, state
 * confirmation, failure, timeout and superseded outcomes must be recorded as they actually happen.
 * No real player, desktop app, device file or cloud credentials are touched.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { WebSocketServer } from 'ws';
import { NO_CAPABILITIES } from '@nmrc/protocol';

// ---------------------------------------------------------------------------
// Part 1: recorder unit checks (fake clock, no DOM)
// ---------------------------------------------------------------------------
const diagSource = (await build({
  entryPoints: ['apps/web/src/diag.ts'],
  bundle: true, format: 'esm', write: false, platform: 'neutral',
})).outputFiles[0].text;
const { DiagRecorder } = await import('data:text/javascript;base64,' + Buffer.from(diagSource).toString('base64'));

const idleStatus = { link: 'online', deviceOnline: true, lan: { connected: false, pongAgeMs: null } };

{
  let now = 0;
  const recorder = new DiagRecorder(() => now);
  recorder.sent('11111111-aaaa-bbbb', 'next', 'lan');
  now = 60;
  recorder.result('11111111-aaaa-bbbb', true);
  now = 1600;
  recorder.cleared('11111111-aaaa-bbbb', 'confirmed-state');
  const report = recorder.report(idleStatus);
  assert.equal(report.totals.commands, 1);
  assert.equal(report.totals.confirmed, 1);
  assert.equal(report.traces[0].id, '11111111', 'trace ids are truncated for correlation only');
  assert.equal(report.traces[0].path, 'lan');
  assert.equal(report.traces[0].outcome, 'confirmed');
  assert.equal(report.traces[0].confirmedBy, 'state');
  assert.equal(report.traces[0].resultMs, 60);
  assert.equal(report.traces[0].confirmMs, 1600);
  assert.equal(report.groups[0].count, 1);
  assert.equal(report.groups[0].confirmed, 1);
  assert.equal(report.groups[0].resultMedianMs, 60);
  assert.equal(report.groups[0].confirmMedianMs, 1600);
  assert.ok(!Number.isNaN(Date.parse(report.exportedAt)));
}

{
  // 20 samples: receipt latency i*10 ms (10..200), confirmation i*100 ms (100..2000).
  let now = 0;
  const recorder = new DiagRecorder(() => now);
  for (let i = 1; i <= 20; i++) {
    const base = now;
    const id = 'volume-' + i;
    recorder.sent(id, 'setVolume', 'cloud');
    now = base + i * 10;
    recorder.result(id, true);
    now = base + i * 100;
    recorder.cleared(id, 'confirmed-state');
    now = base + 5000;
  }
  const group = recorder.report(idleStatus).groups[0];
  assert.equal(group.count, 20);
  assert.equal(group.resultSamples, 20);
  assert.equal(group.resultMedianMs, 100);
  assert.equal(group.resultP95Ms, 190);
  assert.equal(group.confirmSamples, 20);
  assert.equal(group.confirmMedianMs, 1000);
  assert.equal(group.confirmP95Ms, 1900);
  console.log('PASS diag recorder computes nearest-rank median and P95 for receipt and confirmation');
}

{
  let now = 0;
  const recorder = new DiagRecorder(() => now);
  // Receipt failure: result(false) already ends the trace, cleared('failed') must not double count.
  recorder.sent('fail-1', 'pause', 'cloud');
  now = 30;
  recorder.result('fail-1', false);
  recorder.result('fail-1', true); // duplicate/late result must not overwrite the first
  now = 40;
  recorder.cleared('fail-1', 'failed');
  // Relay error notice clears pending without any receipt.
  recorder.sent('fail-2', 'playQueueItem', 'cloud');
  now = 45;
  recorder.cleared('fail-2', 'failed');
  // Timeout, then a late receipt: outcome stays timeout but the arrival is still visible.
  recorder.sent('late-1', 'next', 'cloud');
  now = 5045;
  recorder.cleared('late-1', 'timeout');
  now = 5245;
  recorder.result('late-1', true);
  recorder.cleared('late-1', 'confirmed-state'); // terminal state must not be rewritten
  // Superseded by a newer tap.
  recorder.sent('old-1', 'next', 'lan');
  now = 5300;
  recorder.cleared('old-1', 'superseded');
  now = 5400;
  recorder.cleared('old-1', 'confirmed-state');
  // Connection / epoch change cancels pending.
  recorder.sent('cancel-1', 'setVolume', 'lan');
  now = 5410;
  recorder.cleared('cancel-1', 'cancelled');
  // Timer commands confirm on receipt (no visible player change to wait for).
  recorder.sent('timer-1', 'setSleepTimer', 'cloud');
  now = 5450;
  recorder.result('timer-1', true);
  recorder.cleared('timer-1', 'confirmed-result');

  const report = recorder.report(idleStatus);
  const row = id => report.traces.find(trace => trace.id === id);
  assert.equal(row('fail-1').outcome, 'failed');
  assert.equal(row('fail-1').ok, false);
  assert.equal(row('fail-1').resultMs, 30, 'first receipt wins');
  assert.equal(row('fail-1').confirmMs, null);
  assert.equal(row('fail-2').outcome, 'failed');
  assert.equal(row('fail-2').resultMs, null);
  assert.equal(row('late-1').outcome, 'timeout');
  assert.equal(row('late-1').resultMs, 5200, 'late receipt remains visible after timeout');
  assert.equal(row('late-1').confirmMs, null);
  assert.equal(row('old-1').outcome, 'superseded');
  assert.equal(row('old-1').confirmMs, null);
  assert.equal(row('cancel-1').outcome, 'cancelled');
  assert.equal(row('timer-1').outcome, 'confirmed');
  assert.equal(row('timer-1').confirmedBy, 'result');
  assert.equal(row('timer-1').resultMs, 40);
  assert.equal(row('timer-1').confirmMs, 40);
  assert.deepEqual(report.totals, {
    commands: 6, confirmed: 1, failed: 2, timeout: 1, cancelled: 1, superseded: 1, pending: 0,
  });
  console.log('PASS diag recorder keeps one terminal outcome per command and records late receipts');
}

{
  const recorder = new DiagRecorder(() => 1000);
  for (let i = 0; i < 520; i++) recorder.sent('cmd' + String(i).padStart(4, '0'), 'next', 'cloud');
  assert.equal(recorder.entries().length, 500, 'trace buffer is bounded');
  recorder.result('cmd0000', true); // evicted, must be ignored safely
  recorder.result('cmd0519', true);
  const report = recorder.report(idleStatus);
  assert.equal(report.traces.length, 500);
  assert.equal(report.traces.find(trace => trace.id === 'cmd0000'), undefined);
  assert.equal(report.traces.at(-1).resultMs, 0);
  const serialized = JSON.stringify(report);
  for (const forbidden of ['token', 'sdp', 'candidate', 'title', 'artist', 'address', '192.168']) {
    assert.equal(serialized.includes(forbidden), false, 'report must not contain ' + forbidden);
  }
  assert.deepEqual(Object.keys(report.traces.at(-1)).sort(), [
    'confirmMs', 'confirmedBy', 'id', 'name', 'ok', 'outcome', 'path', 'resultMs',
  ]);
  recorder.clear();
  assert.equal(recorder.entries().length, 0);
  assert.equal(recorder.report(idleStatus).groups.length, 0);
  console.log('PASS diag recorder bounds retained traces and exports no sensitive fields');
}

// ---------------------------------------------------------------------------
// Browser fixtures
// ---------------------------------------------------------------------------
const panelScript = (await build({
  stdin: {
    contents: `
      import { DiagRecorder, mountDiagPanel } from './apps/web/src/diag';
      import { LanLink } from './apps/web/src/lan';
      let now = 0;
      const recorder = new DiagRecorder(() => now);
      window.setNow = value => { now = value; };
      window.recorder = recorder;
      window.__status = { link: 'online', deviceOnline: true, lan: { connected: false, pongAgeMs: null } };
      window.notify = () => {};
      window.unmount = mountDiagPanel({
        recorder,
        status: () => window.__status,
        subscribe: listener => { window.notify = listener; return () => {}; },
      });
      window.LanLink = LanLink;
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, format: 'iife', platform: 'browser',
})).outputFiles[0].text;

const cloudScript = (await build({
  stdin: {
    contents: `
      import { RemoteClient } from './apps/web/src/remote';
      import { DiagRecorder, mountDiagPanel } from './apps/web/src/diag';
      import { enableCloudStorage } from './apps/web/src/storage';
      enableCloudStorage();
      const client = new RemoteClient(location.origin, true);
      const recorder = new DiagRecorder();
      client.attachDiagnostics(recorder);
      window.client = client;
      window.recorder = recorder;
      mountDiagPanel({
        recorder,
        status: () => client.diagnosticsStatus(),
        subscribe: listener => client.subscribe(() => listener()),
      });
      client.restoreSession().then(() => client.connect());
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, format: 'iife', platform: 'browser',
})).outputFiles[0].text;

const state = (seq, title) => ({
  seq, status: 'playing', updatedAt: Date.now(), volume: 50, muted: false, position: 1, duration: 180,
  player: { id: 'fixture', name: 'Fixture' },
  track: { id: 't' + seq, title, artist: 'Artist', album: 'Album', duration: 180, coverId: null },
  capabilities: { ...NO_CAPABILITIES, playPause: true, next: true, previous: true, metadata: true, album: true },
});

function createPanelServer() {
  const server = createServer((req, res) => {
    if (req.url === '/module.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end(panelScript);
    }
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html><body><script src="/module.js"></script>');
    }
    res.writeHead(404).end();
  });
  return server;
}

const service = {
  onCommand: null,
  sockets: new Set(),
  greet(ws) {
    const send = message => ws.readyState === 1 && ws.send(JSON.stringify(message));
    send({ type: 'hello.ack', role: 'mobile', serverTime: Date.now(), heartbeatIntervalMs: 25000,
      cloudVersion: 1, epoch: 9 });
    send({ type: 'presence.update', deviceId: 'dev_diag', online: true });
    send({ type: 'state.update', epoch: 9, state: state(10, 'Start Song') });
  },
};

function createCloudServer() {
  const server = createServer((req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    if (req.url === '/module.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end(cloudScript);
    }
    if (req.url === '/api/session' && req.method === 'GET') return json(200, { deviceName: 'Test desktop' });
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html><body><script src="/module.js"></script>');
    }
    res.writeHead(404).end();
  });
  const wss = new WebSocketServer({ server, path: '/ws', verifyClient: ({ origin }) => !origin || origin === 'http://127.0.0.1:' + server.address().port });
  server.__wss = wss;
  server.__clients = service.sockets;
  wss.on('connection', ws => {
    service.sockets.add(ws);
    ws.on('close', () => service.sockets.delete(ws));
    ws.on('message', raw => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      const send = data => ws.readyState === 1 && ws.send(JSON.stringify(data));
      if (message.type === 'mobile.hello') service.greet(ws);
      else if (message.type === 'cloud.ping') send({ type: 'cloud.pong' });
      else if (message.type === 'mobile.command') service.onCommand?.(message.command, send);
    });
  });
  return server;
}

const browser = await puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--disable-gpu', '--mute-audio', '--disable-background-networking'],
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function closeServer(server) {
  for (const ws of server.__clients ?? []) ws.terminate();
  server.__wss?.close();
  server.closeAllConnections?.();
  server.close();
}

async function openPage(server, path = '/') {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const wait = async (predicate, label, timeout = 8000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (await page.evaluate(predicate)) return;
      await sleep(40);
    }
    throw Error('Timeout waiting for ' + label);
  };
  await page.goto(origin + path);
  return { page, errors, wait };
}

try {
  // -------------------------------------------------------------------------
  // Part 2: panel rendering, copy/clear/collapse and LanLink health criterion
  // -------------------------------------------------------------------------
  const panelServer = createPanelServer();
  const panel = await openPage(panelServer);
  {
    const { page, errors, wait } = panel;
    await wait(() => Boolean(document.querySelector('#nmrc-diag')), 'panel mounted');
    const initial = await page.evaluate(() => document.querySelector('#nmrc-diag').innerText);
    assert.match(initial, /云端已连接 · 电脑在线/);
    assert.match(initial, /直连未建立，控制走云端/);
    assert.doesNotMatch(initial, /直连已建立/);
    assert.match(initial, /暂无指令记录/);

    await page.evaluate(() => {
      window.__status = { link: 'online', deviceOnline: true, lan: { connected: true, pongAgeMs: 320 } };
      window.notify();
    });
    await wait(() => document.querySelector('#nmrc-diag').innerText.includes('直连已建立'), 'fresh direct status');
    assert.match(await page.evaluate(() => document.querySelector('#nmrc-diag').innerText), /最近 pong 0\.3s 前/);

    await page.evaluate(() => {
      window.__status = { link: 'online', deviceOnline: true, lan: { connected: false, pongAgeMs: 5200 } };
      window.notify();
    });
    await wait(() => document.querySelector('#nmrc-diag').innerText.includes('直连心跳超时'), 'stale pong status');
    const stale = await page.evaluate(() => document.querySelector('#nmrc-diag').innerText);
    assert.doesNotMatch(stale, /直连已建立/, 'direct must only be shown while the channel is open and pong is fresh');

    await page.evaluate(() => {
      window.__status = { link: 'online', deviceOnline: true, lan: { connected: true, pongAgeMs: 300 } };
      window.notify();
      window.setNow(0);
      window.recorder.sent('aaaa1111-0000', 'next', 'lan');
      window.setNow(54);
      window.recorder.result('aaaa1111-0000', true);
      window.setNow(1540);
      window.recorder.cleared('aaaa1111-0000', 'confirmed-state');
      window.setNow(2000);
      window.recorder.sent('bbbb2222-0000', 'pause', 'cloud');
      window.setNow(7000);
      window.recorder.cleared('bbbb2222-0000', 'timeout');
    });
    await wait(() => document.querySelectorAll('#nmrc-diag tr[data-group]').length === 2, 'two summary rows');
    const rows = await page.evaluate(() => [...document.querySelectorAll('#nmrc-diag tr[data-group]')].map(row =>
      ({ group: row.dataset.group, cells: [...row.children].map(cell => cell.textContent) })));
    const directRow = rows.find(row => row.group === 'next|lan');
    assert.ok(directRow, 'direct command grouped separately from cloud');
    assert.deepEqual(directRow.cells, ['next', '直连', '1', '54ms / 54ms', '1.54s / 1.54s']);
    assert.deepEqual(rows.find(row => row.group === 'pause|cloud').cells, ['pause', '云端', '1', '— / —', '— / —']);
    const recent = await page.evaluate(() => [...document.querySelectorAll('#nmrc-diag [data-outcome]')].map(node => node.textContent));
    assert.equal(recent[0], 'pause · 云端 · 回执 — · 确认 — · 超时', 'newest command is listed first');
    assert.equal(recent[1], 'next · 直连 · 回执 54ms · 确认 1.54s · 已确认');

    // Copy exports JSON with the same numbers and the current status.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copied = text; } },
      });
      [...document.querySelectorAll('#nmrc-diag button')].find(button => button.textContent === '复制').click();
    });
    await wait(() => typeof window.__copied === 'string', 'copied report');
    const copied = JSON.parse(await page.evaluate(() => window.__copied));
    assert.equal(copied.status.lan.connected, true);
    assert.equal(copied.groups.length, 2);
    assert.equal(copied.traces.length, 2);
    assert.equal(copied.traces[0].name, 'next');
    assert.equal(copied.traces[0].resultMs, 54);
    assert.equal(copied.traces[0].confirmMs, 1540);

    // Collapse and expand.
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('#nmrc-diag button')].find(node => node.textContent === '收起');
      button.click();
    });
    await wait(() => document.querySelector('#nmrc-diag').classList.contains('collapsed'), 'panel collapsed');
    await page.evaluate(() => {
      [...document.querySelectorAll('#nmrc-diag button')].find(node => node.textContent === '展开').click();
    });
    await wait(() => !document.querySelector('#nmrc-diag').classList.contains('collapsed'), 'panel expanded');

    // Clear.
    await page.evaluate(() => {
      [...document.querySelectorAll('#nmrc-diag button')].find(node => node.textContent === '清空').click();
    });
    await wait(() => document.querySelector('#nmrc-diag').innerText.includes('暂无指令记录'), 'panel cleared');
    assert.equal(await page.evaluate(() => window.recorder.entries().length), 0);

    const health = await page.evaluate(() => {
      const link = new window.LanLink(() => true, () => {});
      const out = { initial: link.health() };
      link.pc = { connectionState: 'connected' };
      link.channel = { readyState: 'open' };
      out.noPong = link.health();
      link.lastPong = performance.now() - 120;
      out.fresh = link.health();
      link.lastPong = performance.now() - 5200;
      out.stale = link.health();
      link.lastPong = performance.now() - 120;
      link.channel.readyState = 'closed';
      out.closedChannel = link.health();
      link.channel.readyState = 'open';
      link.pc.connectionState = 'disconnected';
      out.pcDown = link.health();
      link.pc.connectionState = 'connected';
      let sent = null;
      link.channel = { readyState: 'open', send: data => { sent = data; } };
      out.tryFresh = link.tryCommand({ commandId: 'c1', name: 'next', issuedAt: Date.now() });
      out.sentName = sent && JSON.parse(sent).command.name;
      link.lastPong = performance.now() - 9000;
      sent = null;
      out.tryStale = link.tryCommand({ commandId: 'c2', name: 'next', issuedAt: Date.now() });
      out.sentAfterStale = sent;
      return out;
    });
    assert.equal(health.initial.connected, false);
    assert.equal(health.initial.pongAgeMs, null);
    assert.equal(health.noPong.connected, false);
    assert.equal(health.fresh.connected, true);
    assert.ok(health.fresh.pongAgeMs >= 100 && health.fresh.pongAgeMs < 2000);
    assert.equal(health.stale.connected, false);
    assert.ok(health.stale.pongAgeMs >= 5000);
    assert.equal(health.closedChannel.connected, false);
    assert.equal(health.pcDown.connected, false);
    assert.equal(health.tryFresh, true);
    assert.equal(health.sentName, 'next');
    assert.equal(health.tryStale, false, 'stale pong must block direct send');
    assert.equal(health.sentAfterStale, null, 'a blocked command must not reach the channel');

    await page.evaluate(() => window.unmount());
    assert.equal(await page.evaluate(() => Boolean(document.querySelector('#nmrc-diag'))), false);
    assert.deepEqual(errors, []);
    await page.close();
    closeServer(panelServer);
    console.log('PASS panel shows direct only with fresh pong, exports/clears traces and unmounts cleanly');
  }

  // -------------------------------------------------------------------------
  // Part 3: real RemoteClient records path, receipt and real-state confirmation
  // -------------------------------------------------------------------------
  const cloudServer = createCloudServer();
  const cloud = await openPage(cloudServer);
  {
    const { page, errors, wait } = cloud;
    let scenario = 'A';
    service.onCommand = null;
    await wait(() => client.getState().link === 'online' &&
      client.getState().playback?.track?.title === 'Start Song' &&
      client.getState().deviceOnline, 'fixture online');

    // A: cloud command confirmed by a real state change.
    scenario = 'A';
    service.onCommand = (command, send) => {
      if (command.name !== 'next' || scenario !== 'A') return;
      setTimeout(() => send({ type: 'command.result', result: { commandId: command.commandId, ok: true, executedAt: Date.now() } }), 40);
      setTimeout(() => send({ type: 'state.update', epoch: 9, state: state(11, 'Next Song') }), 180);
    };
    await page.evaluate(() => client.sendCommand('next'));
    await wait(() => client.getState().playback?.track?.title === 'Next Song' && !client.getState().pending, 'next confirmed', 4000);
    const reportA = await page.evaluate(() => window.recorder.report(client.diagnosticsStatus()));
    const nextA = reportA.traces.find(trace => trace.name === 'next');
    assert.equal(nextA.path, 'cloud', 'no direct channel exists in this fixture');
    assert.equal(nextA.outcome, 'confirmed');
    assert.equal(nextA.confirmedBy, 'state');
    assert.ok(nextA.resultMs >= 20 && nextA.resultMs < 1500, 'receipt latency ' + nextA.resultMs);
    assert.ok(nextA.confirmMs >= 140 && nextA.confirmMs < 2500, 'confirm latency ' + nextA.confirmMs);
    assert.ok(nextA.confirmMs > nextA.resultMs, 'real confirmation must arrive after the receipt');
    const groupA = reportA.groups.find(group => group.name === 'next' && group.path === 'cloud');
    assert.equal(groupA.count, 1);
    assert.equal(groupA.confirmed, 1);
    assert.equal(reportA.status.lan.connected, false);
    assert.match(await page.evaluate(() => document.querySelector('#nmrc-diag').innerText), /直连未建立/);
    assert.match(await page.evaluate(() => document.querySelector('#nmrc-diag').innerText), /next · 云端 · .*已确认/);

    // B: failed receipt.
    scenario = 'B';
    service.onCommand = (command, send) => {
      if (command.name !== 'pause' || scenario !== 'B') return;
      setTimeout(() => send({ type: 'command.result', result: { commandId: command.commandId, ok: false, error: '模拟失败', executedAt: Date.now() } }), 30);
    };
    await page.evaluate(() => client.sendCommand('pause'));
    await wait(() => !client.getState().pending && (client.getState().error ?? '').includes('模拟失败'), 'failed receipt', 4000);
    const reportB = await page.evaluate(() => window.recorder.report(client.diagnosticsStatus()));
    const pauseB = reportB.traces.find(trace => trace.name === 'pause');
    assert.equal(pauseB.outcome, 'failed');
    assert.equal(pauseB.ok, false);
    assert.ok(pauseB.resultMs !== null && pauseB.resultMs < 1500);
    assert.equal(pauseB.confirmMs, null);

    // C: no receipt and no state change -> phone-side timeout (cloud wait is 5 s).
    scenario = 'C';
    service.onCommand = () => {};
    await page.evaluate(() => client.sendCommand('toggleMute'));
    await wait(() => !client.getState().pending && client.getState().error !== null, 'timeout clears pending', 8000);
    const reportC = await page.evaluate(() => window.recorder.report(client.diagnosticsStatus()));
    const muteC = reportC.traces.find(trace => trace.name === 'toggleMute');
    assert.equal(muteC.outcome, 'timeout');
    assert.equal(muteC.resultMs, null);
    assert.equal(muteC.confirmMs, null);
    assert.equal(reportC.totals.timeout, 1);

    // D: a second tap replaces an unconfirmed command; the first one must be marked superseded.
    scenario = 'D';
    service.onCommand = (command, send) => {
      if (command.name !== 'previous' || scenario !== 'D') return;
      setTimeout(() => send({ type: 'command.result', result: { commandId: command.commandId, ok: true, executedAt: Date.now() } }), 30);
      setTimeout(() => send({ type: 'state.update', epoch: 9, state: state(13, 'Previous Song') }), 150);
    };
    await page.evaluate(() => { client.sendCommand('next'); client.sendCommand('previous'); });
    await wait(() => client.getState().playback?.track?.title === 'Previous Song' && !client.getState().pending, 'previous confirmed', 4000);
    const reportD = await page.evaluate(() => window.recorder.report(client.diagnosticsStatus()));
    const lastTwo = reportD.traces.slice(-2);
    assert.equal(lastTwo[0].name, 'next');
    assert.equal(lastTwo[0].outcome, 'superseded');
    assert.equal(lastTwo[0].confirmMs, null);
    assert.equal(lastTwo[1].name, 'previous');
    assert.equal(lastTwo[1].outcome, 'confirmed');
    assert.equal(lastTwo[1].confirmedBy, 'state');
    assert.equal(reportD.groups.reduce((sum, group) => sum + group.count, 0), 5);
    const panelText = await page.evaluate(() => document.querySelector('#nmrc-diag').innerText);
    assert.match(panelText, /被新指令覆盖/);
    assert.match(panelText, /超时/);
    assert.match(panelText, /失败/);
    assert.match(panelText, /直连未建立/);
    assert.deepEqual(errors, []);
    await page.close();
    closeServer(cloudServer);
    console.log('PASS real client records cloud path, receipt, real-state confirmation, failure, timeout and superseded');
  }
} finally {
  await browser.close();
}

console.log('PASS diagnostics panel and health criterion checks complete');
