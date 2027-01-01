/**
 * Stability and resource-leak stress checks in isolated fixtures.
 * Covers 100 real WebRTC connect/disconnect cycles, repeated cloud/LAN switching,
 * slow player responses with continuous commands, multiple bindings, and repeated
 * disconnect/recover/revoke/reconnect cycles with pending/active/native/memory probes.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { WebSocketServer } from 'ws';
import { NO_CAPABILITIES } from '@nmrc/protocol';
import { isLanSdp } from '../apps/cloud/src/lan.ts';

for (const [project, extra] of [
  ['tests/lan/lan.csproj', []],
  ['tests/revocation/RevocationQueueChecks.csproj', ['-p:LanDirect=true']],
]) {
  const args = ['build', resolve(project), '-p:NuGetAudit=false', ...extra];
  if (existsSync(resolve('.temp/lan-proof'))) args.push('--source', resolve('.temp/lan-proof'));
  const result = spawnSync('dotnet', args, { stdio: 'inherit' });
  assert.equal(result.status, 0, 'failed to build ' + project);
}
const lanDll = resolve('tests/lan/bin/Debug/net10.0/lan.dll');
const revocationDll = resolve('tests/revocation/bin/Debug/net10.0/RevocationQueueChecks.dll');
const local = new Set(Object.values(networkInterfaces()).flat().filter(addr =>
  addr.family === 'IPv4' && !addr.internal && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(addr.address)
).map(addr => addr.address));
assert.ok(local.size, 'A private IPv4 interface is required for the LAN stress check');
const sleep = ms => new Promise(done => setTimeout(done, ms));

const clientScript = (await build({
  stdin: {
    contents: `
      import { RemoteClient } from './apps/web/src/remote';
      import { enableCloudStorage } from './apps/web/src/storage';
      enableCloudStorage();
      const client = new RemoteClient(location.origin, true);
      window.client = client;
      client.restoreSession().then(() => client.connect());
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, platform: 'browser',
})).outputFiles[0].text;

async function setupLan(extraEnv = {}) {
  const executed = [], cloudCommands = [];
  let desktop, phone, ready = false, announced = false, activePeer = null, peerCounter = 0, fallback = false, failure;
  const server = createServer((req, res) => {
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end('<!doctype html><script src="/fixture.js"></script>');
    }
    if (req.url === '/fixture.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      return res.end(clientScript);
    }
    if (req.url === '/api/session' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ deviceName: 'Test desktop' }));
    }
    res.writeHead(404).end();
  });
  const sockets = new WebSocketServer({
    server, path: '/ws',
    verifyClient: ({ origin }) => !origin || origin === 'http://127.0.0.1:' + server.address().port,
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  const epoch = 1;
  const send = (ws, data) => { if (ws?.readyState === 1) ws.send(JSON.stringify(data)); };
  const announce = () => {
    if (ready && phone && !announced) {
      announced = true;
      send(phone, { type: 'lan.available', epoch });
    }
  };
  function onFrame(ws, msg) {
    const type = msg.type;
    if (type === 'cloud.ping') { send(ws, { type: 'cloud.pong' }); return; }
    if (type === 'desktop.hello' || type === 'mobile.hello') {
      const role = type.split('.')[0];
      send(ws, {
        type: 'hello.ack', role, serverTime: Date.now(), heartbeatIntervalMs: 25000,
        cloudVersion: 1, lanVersion: 1, epoch: role === 'mobile' ? 0 : epoch,
      });
      if (role === 'desktop') {
        desktop = ws;
        send(ws, { type: 'cloud.subscription', active: true });
      } else {
        phone = ws;
        send(ws, { type: 'presence.update', deviceId: 'test_desktop', online: true });
        send(ws, { type: 'state.update', epoch, state: {
          seq: 1, status: 'playing', updatedAt: Date.now(), volume: 61, muted: false, position: 1, duration: 180,
          player: { id: 'fixture', name: 'Fixture' },
          track: { id: '0', title: 'Fixture 0', artist: 'Test', album: 'Example', coverId: null, duration: 180 },
          capabilities: { ...NO_CAPABILITIES, playPause: true, next: true, previous: true, metadata: true, album: true },
        } });
      }
      announce();
      return;
    }
    if (ws === desktop) {
      switch (type) {
        case 'desktop.lan.ready':
          ready = true;
          announce();
          break;
        case 'desktop.lan.offer':
          assert.equal(msg.peerId, activePeer);
          assert.ok(isLanSdp(msg.sdp, 'offer'));
          send(phone, { type: 'lan.offer', peerId: msg.peerId, sdp: msg.sdp });
          break;
        case 'desktop.command.result':
          if (fallback) send(phone, { type: 'command.result', result: msg.result });
          break;
        case 'desktop.state':
          if (fallback) send(phone, { type: 'state.update', epoch, state: msg.state });
          break;
        default:
          break;
      }
    }
    if (ws === phone) {
      switch (type) {
        case 'mobile.lan.open':
          activePeer = 'peer_' + String(++peerCounter).padStart(16, '0');
          send(desktop, { type: 'lan.open', peerId: activePeer, bindingId: 'binding_fixture' });
          break;
        case 'mobile.lan.close':
          if (desktop && (!msg.peerId || msg.peerId === activePeer))
            send(desktop, { type: 'lan.close', peerId: msg.peerId ?? activePeer });
          if (!msg.peerId || msg.peerId === activePeer) activePeer = null;
          break;
        case 'mobile.lan.answer':
          assert.equal(msg.peerId, activePeer);
          assert.ok(isLanSdp(msg.sdp, 'answer'));
          send(desktop, { type: 'lan.answer', peerId: msg.peerId, sdp: msg.sdp });
          break;
        case 'mobile.command':
          cloudCommands.push(msg.command.name);
          assert.ok(fallback, 'Unexpected mobile command over relay');
          send(desktop, {
            type: 'command.relay', command: msg.command, epoch,
            deadline: Date.now() + 5000, bindingId: 'binding_fixture',
          });
          break;
        default:
          break;
      }
    }
  }
  sockets.on('connection', ws => ws.on('message', raw => {
    try { onFrame(ws, JSON.parse(raw.toString())); } catch (error) { failure = error; }
  }));
  const child = spawn('dotnet', [lanDll, String(port)], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    env: { ...process.env, ...extraEnv },
  });
  const samples = [];
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.startsWith('CHECK ')) samples.push(JSON.parse(line.slice(6)));
    else if (line.startsWith('{')) executed.push(JSON.parse(line));
  });
  const sample = async () => {
    const before = samples.length;
    child.stdin.write('inspect\n');
    const until = Date.now() + 3000;
    while (Date.now() < until && samples.length === before) await sleep(25);
    assert.ok(samples.length > before, 'probe did not respond');
    return samples.at(-1);
  };
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    child.stdin.end();
    await sleep(50);
    if (child.exitCode === null) child.kill();
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    await new Promise(done => server.close(done));
  };
  return {
    server, sockets, port, send, executed, cloudCommands, sample, cleanup,
    get phone() { return phone; },
    get desktop() { return desktop; },
    setFallback: value => { fallback = value; },
    setFailure: error => { failure = error; },
    get failure() { return failure; },
  };
}

async function runBrowserStress(browser) {
  const context = await browser.createBrowserContext();
  const env = await setupLan();
  const page = await context.newPage();
  page.on('pageerror', error => { env.setFailure(error); });
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto('http://127.0.0.1:' + env.port);
  const wait = async (predicate, label, timeout = 8000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (env.failure) throw env.failure;
      if (await page.evaluate(predicate)) return;
      await sleep(25);
    }
    throw Error('Timeout waiting for ' + label);
  };
  try {
    await wait(() => window.client?.getState().playback?.track?.title === 'Fixture 0', 'initial state');
    await wait(() => Boolean(client.lan?.lastPong), 'initial direct pong', 16000);
    const baseline = await env.sample();
    console.log('stress baseline', JSON.stringify(baseline));

    // 100 real WebRTC connect/disconnect cycles.
    for (let cycle = 1; cycle <= 100; cycle++) {
      await page.evaluate(() => { window.__oldPong = client.lan.lastPong; client.lan.close(); });
      env.send(env.phone, { type: 'lan.available', epoch: 1 });
      await wait(() => Boolean(client.lan?.lastPong) && client.lan.lastPong > window.__oldPong,
        'WebRTC cycle ' + cycle, 6000);
      if (cycle % 25 === 0) {
        const probe = await env.sample();
        assert.ok(probe.peers <= 1 && probe.nativePeers <= 1,
          'peer handles must not accumulate: ' + JSON.stringify(probe));
        assert.equal(probe.pending, 0);
        assert.equal(probe.active, 0);
      }
    }
    const afterCycles = await env.sample();
    assert.equal(afterCycles.peers, 1);
    assert.equal(afterCycles.nativePeers, 1);
    assert.equal(afterCycles.pending, 0);
    assert.equal(afterCycles.active, 0);
    assert.equal(afterCycles.queue, 0);
    console.log('PASS 100 LAN connect/disconnect cycles; probe', JSON.stringify(afterCycles));

    // Repeated cloud/LAN path switching with real state confirmation.
    env.setFallback(true);
    for (let iteration = 1; iteration <= 20; iteration++) {
      const previousExecuted = env.executed.length;
      const previousCloud = env.cloudCommands.length;
      await page.evaluate(() => {
        client.lan.lastPong = performance.now() - 4100;
        client.sendCommand('next');
      });
      const until = Date.now() + 4000;
      while (Date.now() < until && env.executed.length === previousExecuted) await sleep(20);
      assert.ok(env.executed.length > previousExecuted, 'command must execute via cloud fallback');
      assert.ok(env.cloudCommands.length > previousCloud, 'stale direct path must fall back to cloud');
      const expectedTitle = 'Fixture ' + env.executed.length;
      const stateUntil = Date.now() + 5000;
      let currentTitle = '';
      while (Date.now() < stateUntil) {
        currentTitle = await page.evaluate(() => client.getState().playback?.track?.title ?? '');
        if (currentTitle === expectedTitle) break;
        await sleep(25);
      }
      assert.equal(currentTitle, expectedTitle, 'state after fallback ' + iteration);
      await page.evaluate(() => {
        if (client.lan?.channel?.readyState === 'open') client.lan.channel.send('ping');
      });
      await wait(() => Boolean(client.lan?.lastPong) &&
        performance.now() - client.lan.lastPong < 3000, 'direct heartbeat recovery ' + iteration, 8000);
    }
    const afterSwitch = await env.sample();
    assert.equal(afterSwitch.pending, 0);
    assert.equal(afterSwitch.active, 0);
    assert.equal(afterSwitch.queue, 0);
    assert.ok(afterSwitch.peers <= 1 && afterSwitch.nativePeers <= 1);
    assert.equal(env.executed.length, 20);
    assert.equal(env.cloudCommands.length, 20);
    console.log('PASS 20 cloud/LAN path switches with verified state; probe', JSON.stringify(afterSwitch));

    // Close final direct link and verify everything settles.
    env.setFallback(false);
    await page.evaluate(() => client.lan.close());
    let end = null;
    for (let i = 0; i < 30; i++) {
      end = await env.sample();
      if (end.peers === 0 && end.nativePeers === 0) break;
      await sleep(100);
    }
    assert.ok(end);
    assert.equal(end.peers, 0);
    assert.equal(end.nativePeers, 0);
    assert.equal(end.pending, 0);
    assert.equal(end.active, 0);
    assert.equal(end.queue, 0);
    assert.ok(end.memory - baseline.memory < 16 * 1024 * 1024,
      `memory grew too much: ${baseline.memory} -> ${end.memory}`);
    assert.ok(end.threads - baseline.threads <= 12,
      `thread count grew too much: ${baseline.threads} -> ${end.threads}`);
    console.log('PASS browser stress idle resources; probe', JSON.stringify(end));

    // Slow player responses with continuous commands.
    await env.cleanup();
    const slow = await setupLan({ NMRC_LAN_TEST_READBACK_MS: '1500' });
    const slowPage = await context.newPage();
    slowPage.on('pageerror', error => { slow.setFailure(error); });
    await slowPage.goto('http://127.0.0.1:' + slow.port);
    const slowWait = async (predicate, label, timeout = 15000) => {
      const until = Date.now() + timeout;
      while (Date.now() < until) {
        if (slow.failure) throw slow.failure;
        if (await slowPage.evaluate(predicate)) return;
        await sleep(40);
      }
      throw Error('Timeout waiting for ' + label);
    };
    try {
      await slowWait(() => window.client?.getState().playback?.track?.title === 'Fixture 0', 'slow initial state');
      await slowWait(() => Boolean(client.lan?.lastPong), 'slow initial pong', 16000);
      await slowPage.evaluate(() => {
        client.sendCommand('next');
        client.sendCommand('next');
        client.sendCommand('next');
      });
      await slowWait(() => client.getState().playback?.track?.title === 'Fixture 3' &&
        !client.getState().pending, 'three slow commands completed');
      await sleep(300);
      assert.deepEqual(slow.executed.map(entry => entry.name), ['next', 'next', 'next']);
      assert.equal(slow.cloudCommands.length, 0);
      const slowProbe = await slow.sample();
      assert.equal(slowProbe.pending, 0);
      assert.equal(slowProbe.active, 0);
      assert.equal(slowProbe.queue, 0);
      assert.equal(slowProbe.peers, 1);
      console.log('PASS continuous commands during slow player read-back; probe', JSON.stringify(slowProbe));
      await slowPage.close();
    } finally {
      await slow.cleanup();
    }
  } finally {
    await context.close();
    await env.cleanup().catch(() => {});
  }
}

async function runNodeStress() {
  // Multiple bindings simultaneously and revocation while commands flow.
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const port = server.address().port;
  const executed = [], samples = [];
  let connectionCount = 0;
  let socket;
  const send = (ws, message) => { if (ws?.readyState === 1) ws.send(JSON.stringify(message)); };
  const submit = (ws, name, bindingId) => {
    const commandId = randomUUID();
    send(ws, {
      type: 'command.relay', bindingId,
      command: { name, commandId, issuedAt: Date.now() },
      epoch: connectionCount, deadline: Date.now() + 5000,
    });
    return commandId;
  };
  server.on('connection', ws => {
    socket = ws;
    ws.on('message', raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'desktop.hello') {
        connectionCount++;
        send(ws, {
          type: 'hello.ack', role: 'desktop', serverTime: Date.now(), heartbeatIntervalMs: 25000,
          cloudVersion: 1, lanVersion: 1, epoch: connectionCount,
        });
      }
      if (message.type === 'pong') {
        ws.pongWaiters = (ws.pongWaiters ?? 0) + 1;
      }
    });
  });
  const child = spawn('dotnet', [revocationDll, String(port)], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.startsWith('CHECK ')) samples.push(JSON.parse(line.slice(6)));
    else if (line.startsWith('{')) executed.push(JSON.parse(line));
  });
  const until = async (predicate, label, timeout = 10000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await sleep(25);
    }
    throw Error('Timeout waiting for ' + label);
  };
  const sample = async () => {
    const before = samples.length;
    child.stdin.write('inspect\n');
    await until(() => samples.length > before, 'probe');
    return samples.at(-1);
  };
  try {
    await until(() => connectionCount >= 1, 'first connection');
    const bindings = ['P1', 'P2', 'P3'];
    for (let i = 0; i < 30; i++) submit(socket, 'play', bindings[i % 3]);
    await until(() => executed.length === 30, 'first 30 commands');
    send(socket, { type: 'binding.revoked', bindingId: 'P2' });
    await sleep(100);
    for (let i = 0; i < 30; i++) submit(socket, 'play', bindings[i % 3]);
    await until(() => executed.length === 50, 'only valid bindings execute after P2 revoked');
    await sleep(250);
    assert.equal(executed.filter(entry => entry.bindingId === 'P2').length, 10,
      'revoked binding must not execute later commands');
    assert.equal(executed.length, 50);
    const multi = await sample();
    assert.equal(multi.pending, 0);
    assert.equal(multi.active, 0);
    assert.equal(multi.queue, 0);
    assert.equal(multi.pendingRevocations, 0);
    console.log('PASS multi-binding concurrency and one revoked binding isolated; probe', JSON.stringify(multi));

    const base = await sample();
    let lastExecuted = executed.length;
    for (let cycle = 1; cycle <= 5; cycle++) {
      const previousConnections = connectionCount;
      socket.close(1001, 'stress cycle');
      await until(() => connectionCount > previousConnections, 'reconnect cycle ' + cycle, 10000);
      send(socket, { type: 'binding.revoked', bindingId: 'cycle_' + cycle });
      await sleep(60);
      submit(socket, 'play', 'cycle_' + cycle);
      submit(socket, 'play', 'valid_' + cycle);
      await until(() => executed.length === lastExecuted + 1, 'valid binding after cycle ' + cycle);
      await sleep(80);
      assert.equal(executed.length, lastExecuted + 1);
      lastExecuted = executed.length;
      const probe = await sample();
      assert.equal(probe.pending, 0);
      assert.equal(probe.active, 0);
      assert.equal(probe.queue, 0);
    }
    const end = await sample();
    assert.equal(end.pending, 0);
    assert.equal(end.active, 0);
    assert.equal(end.queue, 0);
    assert.equal(end.pendingRevocations, 0);
    assert.ok(end.memory - base.memory < 16 * 1024 * 1024,
      `fixture memory grew too much: ${base.memory} -> ${end.memory}`);
    assert.ok(end.threads - base.threads <= 12,
      `fixture threads grew too much: ${base.threads} -> ${end.threads}`);
    console.log('PASS 5 disconnect/recover/revoke/reconnect cycles; probe', JSON.stringify(end));
  } finally {
    child.stdin.end();
    await sleep(50);
    if (child.exitCode === null) child.kill();
    for (const peer of server.clients) peer.terminate();
    server.close();
  }
}

const browser = await puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--disable-gpu', '--mute-audio', '--disable-background-networking'],
});
try {
  await runBrowserStress(browser);
  await runNodeStress();
  console.log('PASS LAN and command stress regression passed');
} finally {
  await browser.close();
}
