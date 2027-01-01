/**
 * Browser checks for the connection-path badge and the network-switch reconnect probe.
 *
 * Run from the repository root on Windows x64 with Chrome (override via NMRC_BROWSER):
 *   node tools/check-network-hint.mjs
 * Uses a loopback relay fixture; no real device, credentials, player or desktop app.
 */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { WebSocketServer } from 'ws';
import { NO_CAPABILITIES } from '@nmrc/protocol';

const script = (await build({
  stdin: {
    contents: `
      import { RemoteClient } from './apps/web/src/remote';
      import { enableCloudStorage } from './apps/web/src/storage';
      import { createMainView } from './apps/web/src/view';
      enableCloudStorage();
      const client = new RemoteClient(location.origin, true);
      window.client = client;
      const main = createMainView({
        onQueuePreview() {}, onGetQueue() {}, onPlayQueueItem() {}, onInsertQueueItem() {},
        onCommand() {}, onVolume() {}, onUnbind() {}, serverBase: location.origin,
        cloud: true, onDismissA2hs() {},
      });
      document.getElementById('app').append(main.element);
      window.__links = [];
      client.subscribe(state => {
        main.update(state, false);
        const text = document.querySelector('.connection-state')?.textContent ?? '';
        const last = window.__links.at(-1);
        if (!last || last.link !== state.link || last.text !== text) window.__links.push({ link: state.link, text });
      });
      client.restoreSession().then(() => client.connect());
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, format: 'iife', platform: 'browser',
})).outputFiles[0].text;

const state = (seq, title) => ({
  seq, status: 'playing', updatedAt: Date.now(), volume: 50, muted: false, position: 1, duration: 180,
  player: { id: 'cloudmusic', name: '网易云音乐' },
  track: { id: 't' + seq, title, artist: 'Artist', album: 'Album', duration: 180, coverId: null },
  capabilities: { ...NO_CAPABILITIES, playPause: true, next: true, previous: true, metadata: true, album: true },
});

const service = {
  sockets: new Set(),
  dead: new Set(),
  connections: 0,
  seq: 10,
  title: 'Song One',
  sendToAll(message) {
    for (const ws of this.sockets) if (ws.readyState === 1) ws.send(JSON.stringify(message));
  },
};

const server = createServer((req, res) => {
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (req.url === '/module.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    return res.end(script);
  }
  if (req.url === '/api/session' && req.method === 'GET') return json(200, { deviceName: 'Test desktop' });
  if (req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><body><div id="app"></div><script src="/module.js"></script>');
  }
  res.writeHead(404).end();
});
const wss = new WebSocketServer({ server, path: '/ws', verifyClient: ({ origin }) => !origin || origin === 'http://127.0.0.1:' + server.address().port });
wss.on('connection', ws => {
  service.connections++;
  service.sockets.add(ws);
  ws.on('close', () => service.sockets.delete(ws));
  ws.on('message', raw => {
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }
    const send = data => { if (!service.dead.has(ws) && ws.readyState === 1) ws.send(JSON.stringify(data)); };
    if (message.type === 'mobile.hello') {
      send({ type: 'hello.ack', role: 'mobile', serverTime: Date.now(), heartbeatIntervalMs: 25000, cloudVersion: 1, epoch: 9 });
      send({ type: 'presence.update', deviceId: 'dev_A', online: true });
      send({ type: 'state.update', epoch: 9, state: state(service.seq, service.title) });
    } else if (message.type === 'cloud.ping') {
      send({ type: 'cloud.pong' });
    }
  });
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--disable-gpu', '--mute-audio', '--disable-background-networking'],
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

try {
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
  await page.goto(origin);
  await wait(() => client.getState().link === 'online' && client.getState().playback?.track?.title === 'Song One', 'fixture online');

  // 1. Without a healthy direct channel the page reports cloud transport.
  assert.equal(await page.evaluate(() => client.getState().transport), 'cloud');
  assert.equal(await page.evaluate(() => {
    const badge = document.querySelector('.transport-badge');
    return { text: badge.textContent, kind: badge.dataset.kind, hidden: badge.hidden,
      status: document.querySelector('.statusbar').textContent.replace(/\s+/g, ' ').trim() };
  }).then(badge => badge.text + '|' + badge.kind + '|' + badge.hidden), '云端|cloud|false');
  console.log('PASS page shows 云端 while connected through the cloud path');

  // 2. Badge follows the shared direct-link health criterion.
  await page.evaluate(() => {
    window.__lanHealth = { connected: true, pongAgeMs: 120 };
    window.__rearms = 0;
    client.lanReady = true;
    client.lan = {
      health: () => window.__lanHealth, close() {}, handle() {}, tryCommand() { return false; },
      rearm() { window.__rearms++; },
    };
  });
  // Trigger a state update so the client recomputes transport from the injected LAN health.
  service.seq = 11; service.title = 'Song Two';
  service.sendToAll({ type: 'state.update', epoch: 9, state: state(11, 'Song Two') });
  await wait(() => client.getState().playback?.track?.title === 'Song Two' && client.getState().transport === 'lan', 'lan transport');
  assert.equal(await page.evaluate(() => {
    const badge = document.querySelector('.transport-badge');
    return badge.textContent + '|' + badge.dataset.kind + '|' + badge.hidden + '|' + badge.getAttribute('aria-label');
  }), '直连|lan|false|当前连接方式：局域网直连');
  await page.evaluate(() => { window.__lanHealth = { connected: false, pongAgeMs: null }; });
  service.seq = 12; service.title = 'Song Three';
  service.sendToAll({ type: 'state.update', epoch: 9, state: state(12, 'Song Three') });
  await wait(() => client.getState().transport === 'cloud', 'cloud transport after direct loss');
  assert.equal(await page.evaluate(() => document.querySelector('.transport-badge').textContent), '云端');
  console.log('PASS transport badge follows fresh-pong direct health and falls back to 云端');

  // 3. An `online` event on a healthy socket must not disturb the connection, but it must
  // re-arm a direct link that is not connected (e.g. after returning from cellular).
  const before = service.connections;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await sleep(2200);
  assert.equal(service.connections, before, 'healthy socket must survive an online event health probe');
  assert.equal(await page.evaluate(() => client.getState().link), 'online');
  assert.equal(await page.evaluate(() => window.__rearms), 1,
    'wake with an unhealthy direct link must request a fresh negotiation immediately');
  await page.evaluate(() => {
    window.__lanHealth = { connected: true, pongAgeMs: 80 };
    window.dispatchEvent(new Event('online'));
  });
  await sleep(400);
  assert.equal(await page.evaluate(() => window.__rearms), 1,
    'a healthy direct link must not be torn down by wake');
  await page.evaluate(() => { window.__lanHealth = { connected: false, pongAgeMs: null }; });
  console.log('PASS online event keeps a healthy socket, re-arms a dead direct link and leaves a healthy one alone');

  // 4. After a network switch the old socket can look OPEN while being dead: probe must rebuild it.
  const oldSockets = [...service.sockets];
  for (const ws of oldSockets) service.dead.add(ws);
  await page.evaluate(() => { window.__links = []; window.dispatchEvent(new Event('online')); });
  const rebuildUntil = Date.now() + 6000;
  let rebuilt = false;
  while (Date.now() < rebuildUntil) {
    if (service.connections > before && await page.evaluate(() =>
      client.getState().link === 'online' && client.getState().playback?.track?.title === 'Song Three')) {
      rebuilt = true;
      break;
    }
    await sleep(50);
  }
  assert.ok(rebuilt, 'connection must rebuild after the probe detects the dead socket');
  assert.equal(service.connections, before + 1, 'exactly one replacement connection');
  const history = await page.evaluate(() => window.__links);
  assert.ok(history.some(entry => entry.link === 'reconnecting'), 'reconnecting state is shown during recovery: ' + JSON.stringify(history));
  assert.ok(history.some(entry => /正在重试|重新连接/.test(entry.text)), 'a retry hint is shown during recovery: ' + JSON.stringify(history));
  service.seq = 13; service.title = 'Song Four';
  service.sendToAll({ type: 'state.update', epoch: 9, state: state(13, 'Song Four') });
  await wait(() => client.getState().playback?.track?.title === 'Song Four', 'state after rebuild');
  console.log('PASS dead half-open socket is detected within the probe window and rebuilt with a visible retry hint');

  assert.deepEqual(errors, []);
  console.log('PASS connection path and network-switch hint checks complete');
} finally {
  await browser.close();
  for (const ws of service.sockets) ws.terminate();
  wss.close();
  server.closeAllConnections?.();
  server.close();
}
