/**
 * Formal lifecycle regression for cancelling queued commands and releasing resources.
 * Covers LAN revoke, direct-link close, cloud connection replacement and deadline cleanup.
 * Uses the isolated tests/revocation fixture with real WebRTC through headless Chrome.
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

const project = resolve('tests/revocation/RevocationQueueChecks.csproj');
const args = ['build', project, '-p:NuGetAudit=false', '-p:LanDirect=true'];
if (existsSync(resolve('.temp/lan-proof'))) args.push('--source', resolve('.temp/lan-proof'));
const buildResult = spawnSync('dotnet', args, { stdio: 'inherit' });
assert.equal(buildResult.status, 0, 'failed to build lifecycle fixture');
const fixtureDll = resolve('tests/revocation/bin/Debug/net10.0/RevocationQueueChecks.dll');

const local = new Set(Object.values(networkInterfaces()).flat().filter(addr =>
  addr.family === 'IPv4' && !addr.internal && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(addr.address)
).map(addr => addr.address));
assert.ok(local.size, 'A private IPv4 interface is required for the lifecycle check');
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

function makeServer() {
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
  return { server, sockets };
}

async function runLanScenario(browser, mode) {
  const { server, sockets } = makeServer();
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const port = server.address().port;
  const peerId = 'peer_' + String(mode === 'revoke' ? 1 : 2).repeat(32);
  const epoch = 1;
  const executed = [], cloudReceipts = [];
  let desktop, phone, failure;
  const send = (ws, data) => ws.send(JSON.stringify(data));
  function onFrame(ws, msg) {
    const type = msg.type;
    if (type === 'cloud.ping') { send(ws, { type: 'cloud.pong' }); return; }
    if (type === 'desktop.hello' || type === 'mobile.hello') {
      const role = type.split('.')[0];
      send(ws, { type: 'hello.ack', role, serverTime: Date.now(), heartbeatIntervalMs: 25000, cloudVersion: 1, lanVersion: 1, epoch });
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
        if (desktop) send(phone, { type: 'lan.available', epoch });
      }
      return;
    }
    if (ws === desktop) {
      switch (type) {
        case 'desktop.lan.ready':
          if (phone) send(phone, { type: 'lan.available', epoch });
          break;
        case 'desktop.lan.offer':
          assert.equal(msg.peerId, peerId);
          assert.ok(isLanSdp(msg.sdp, 'offer'));
          send(phone, { type: 'lan.offer', peerId, sdp: msg.sdp });
          break;
        case 'desktop.command.result':
          cloudReceipts.push(msg.result);
          break;
        default:
          break;
      }
    }
    if (ws === phone) {
      switch (type) {
        case 'mobile.lan.open':
          send(desktop, { type: 'lan.open', peerId, bindingId: 'binding_fixture' });
          break;
        case 'mobile.lan.close':
          send(desktop, { type: 'lan.close', peerId: msg.peerId ?? peerId });
          break;
        case 'mobile.lan.answer':
          assert.equal(msg.peerId, peerId);
          assert.ok(isLanSdp(msg.sdp, 'answer'));
          send(desktop, { type: 'lan.answer', peerId, sdp: msg.sdp });
          break;
        default:
          break;
      }
    }
  }
  sockets.on('connection', ws => ws.on('message', raw => {
    try { onFrame(ws, JSON.parse(raw.toString())); } catch (error) { failure = error; }
  }));
  const child = spawn('dotnet', [fixtureDll, String(port)], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    env: { ...process.env, NMRC_REVOCATION_BLOCK_NEXT: '1' },
  });
  const samples = [];
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.startsWith('CHECK ')) samples.push(JSON.parse(line.slice(6)));
    else if (line.startsWith('{')) executed.push(JSON.parse(line));
  });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', error => { failure = error; });
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto('http://127.0.0.1:' + port);
  const wait = async (predicate, label, timeout = 8000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (failure) throw failure;
      if (child.exitCode !== null) throw Error('fixture exited early');
      if (await page.evaluate(predicate)) return;
      await sleep(30);
    }
    throw Error('Timeout waiting for ' + label);
  };
  const sample = async () => {
    const before = samples.length;
    child.stdin.write('inspect\n');
    const until = Date.now() + 2000;
    while (Date.now() < until && samples.length === before) await sleep(25);
    assert.ok(samples.length > before, 'probe did not respond');
    return samples.at(-1);
  };
  try {
    await wait(() => window.client?.getState().playback?.track?.title === 'Fixture 0', 'initial state');
    await wait(() => Boolean(client.lan?.lastPong), 'WebRTC pong', 16000);
    await page.evaluate(() => {
      client.sendCommand('next');
      client.sendCommand('previous');
      window.__previousId = client.getState().pending?.commandId;
      client.lan.channel.send('ping');
    });
    await sleep(350);
    const initial = await sample();
    assert.equal(initial.pending, 1, 'one executing command leaves one queued pending');
    assert.equal(initial.active, 1);
    assert.equal(initial.peers, 1);
    assert.ok(initial.nativePeers >= 1, 'native peer must be tracked');
    if (mode === 'revoke') {
      send(desktop, { type: 'binding.revoked', bindingId: 'binding_fixture' });
      await sleep(350);
      const mid = await sample();
      assert.equal(mid.revoked, 1);
      assert.equal(mid.peers, 0);
      assert.equal(mid.nativePeers, 0, 'revoked LAN peer must dispose its native handles');
      assert.equal(mid.pending, 0, 'revoked queued command must have a terminal state immediately');
      assert.equal(mid.active, 1, 'already-started command remains active until real completion');
    } else {
      await page.evaluate(() => client.lan.close());
      await sleep(350);
      const mid = await sample();
      assert.equal(mid.revoked, 0);
      assert.equal(mid.peers, 0);
      assert.equal(mid.nativePeers, 0, 'closed LAN peer must dispose its native handles');
      assert.equal(mid.pending, 0, 'cancelled queued command must have a terminal state immediately');
      assert.equal(mid.active, 1);
    }
    const previousId = await page.evaluate(() => window.__previousId);
    assert.ok(previousId, 'queued command id captured');
    send(desktop, {
      type: 'command.relay', bindingId: 'binding_fixture', epoch, deadline: Date.now() + 5000,
      command: { commandId: previousId, name: 'previous', issuedAt: Date.now() },
    });
    await sleep(200);
    assert.deepEqual(executed.map(entry => entry.name), ['next'], 'cancelled cloud duplicate must not execute');
    child.stdin.write('release\n');
    await sleep(750);
    const end = await sample();
    assert.equal(end.active, 0);
    assert.equal(end.pending, 0);
    await sleep(5100);
    const later = await sample();
    assert.equal(later.pending, 0, 'expired deadline must not leave pending records');
    assert.equal(later.nativePeers, 0);
    assert.deepEqual(executed.map(entry => entry.name), ['next']);
    console.log('PASS', mode === 'revoke' ? 'LAN revoke' : 'LAN close',
      'cancels queued command, disposes native peer and keeps dedupe; probe', JSON.stringify(later));
    if (failure) throw failure;
  } finally {
    child.stdin.write('release\n');
    child.stdin.end();
    await context.close();
    await sleep(50);
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    await new Promise(done => server.close(done));
    if (child.exitCode === null) child.kill();
  }
}

async function runCloudReplacementScenario() {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const port = server.address().port;
  const executed = [];
  const samples = [];
  const pongs = [];
  let connectionCount = 0;
  let socket;
  const send = message => { if (socket?.readyState === 1) socket.send(JSON.stringify(message)); };
  const submit = (name, commandId = randomUUID()) => send({
    type: 'command.relay', bindingId: 'binding_fixture',
    command: { name, commandId, issuedAt: Date.now() },
    epoch: connectionCount, deadline: Date.now() + 5000,
  });
  server.on('connection', ws => {
    socket = ws;
    ws.on('message', raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === 'desktop.hello') {
        connectionCount++;
        ws.send(JSON.stringify({
          type: 'hello.ack', role: 'desktop', serverTime: Date.now(), heartbeatIntervalMs: 25000,
          cloudVersion: 1, lanVersion: 1, epoch: connectionCount,
        }));
        if (connectionCount === 1) {
          submit('next');
          submit('previous');
          ws.send(JSON.stringify({ type: 'ping' }));
        } else {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }
      if (message.type === 'pong') pongs.push(connectionCount);
    });
  });
  const child = spawn('dotnet', [fixtureDll, String(port)], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    env: { ...process.env, NMRC_REVOCATION_BLOCK_NEXT: '1' },
  });
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.startsWith('CHECK ')) samples.push(JSON.parse(line.slice(6)));
    else if (line.startsWith('{')) executed.push(JSON.parse(line));
  });
  const until = async (predicate, label, timeout = 9000) => {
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
    await until(() => executed.some(entry => entry.name === 'next'), 'next started');
    await until(() => pongs.length >= 1, 'initial ping/pong');
    await sleep(120);
    const active = await sample();
    assert.equal(active.pending, 1, 'queued cloud command is pending before replacement');
    assert.equal(active.active, 1);
    assert.equal(connectionCount, 1);
    // Replace the cloud session while the first command is still executing.
    socket.close(1001, 'session replaced');
    await until(() => connectionCount >= 2, 'reconnected after connection close', 9000);
    await until(() => pongs.length >= 2, 'ping/pong after reconnect', 3000).catch(() => {});
    await sleep(150);
    const afterReplace = await sample();
    assert.equal(afterReplace.pending, 0, 'connection replacement must cancel queued pending records');
    assert.equal(afterReplace.active, 1, 'already-started command stays active');
    child.stdin.write('release\n');
    await sleep(300);
    const end = await sample();
    assert.equal(end.active, 0);
    assert.equal(end.pending, 0);
    assert.deepEqual(executed.map(entry => entry.name), ['next']);
    console.log('PASS cloud session replacement cancels queued command; probe', JSON.stringify(end));
  } finally {
    child.stdin.write('release\n');
    child.stdin.end();
    await sleep(50);
    for (const peer of server.clients) peer.terminate();
    server.close();
    if (child.exitCode === null) child.kill();
  }
}

const browser = await puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--disable-gpu', '--mute-audio', '--disable-background-networking'],
});
try {
  await runLanScenario(browser, 'revoke');
  await runLanScenario(browser, 'close');
  await runCloudReplacementScenario();
  console.log('PASS command lifecycle regression passed');
} finally {
  await browser.close();
}
