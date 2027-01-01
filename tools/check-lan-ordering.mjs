/**
 * Formal browser regression for LAN readiness/state ordering and desktop lifecycle.
 * Requires tests/lan/bin/Debug/net10.0/lan.dll built with LAN_DIRECT.
 * Uses loopback signaling, real WebRTC, a headless browser and a synthetic player state.
 * No player, real credentials, installed client, or public network is used.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { WebSocketServer } from 'ws';
import { NO_CAPABILITIES } from '@nmrc/protocol';

const fixtureDll = resolve('tests/lan/bin/Debug/net10.0/lan.dll');
const script = (await build({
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

const httpServer = createServer((req, res) => {
  if (req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><script src="/fixture.js"></script>');
  }
  if (req.url === '/fixture.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    return res.end(script);
  }
  if (req.url === '/api/session' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ deviceName: 'Test desktop' }));
  }
  res.writeHead(404).end();
});
const sockets = new WebSocketServer({
  server: httpServer, path: '/ws',
  verifyClient: ({ origin }) => !origin || origin === 'http://127.0.0.1:' + httpServer.address().port,
});
httpServer.listen(0, '127.0.0.1');
await once(httpServer, 'listening');
const port = httpServer.address().port;
const origin = 'http://127.0.0.1:' + port;
const sleep = ms => new Promise(done => setTimeout(done, ms));

let config, desktop, phone, desktopReady, phoneLanPending, announcedEpoch, peerCounter, epochCounter;
let activePeerId, fallback, events, executed, cloudCommands, failure;
const send = (ws, message) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(message)); };

function resetState(overrides) {
  config = { stateFirst: true, stateDelay: 60, epochOnAvailable: false, ...overrides };
  desktop = undefined;
  phone = undefined;
  desktopReady = false;
  phoneLanPending = false;
  announcedEpoch = 0;
  peerCounter = 0;
  epochCounter = 0;
  activePeerId = null;
  fallback = false;
  events = [];
  executed = [];
  cloudCommands = [];
  failure = undefined;
}

function initialState(epoch) {
  return {
    type: 'state.update', epoch,
    state: {
      seq: 1, status: 'playing', updatedAt: Date.now(), volume: 61, muted: false, position: 1, duration: 180,
      player: { id: 'fixture', name: 'Fixture' },
      track: { id: '0', title: 'Fixture 0', artist: 'Test', album: 'Example', coverId: null, duration: 180 },
      capabilities: { ...NO_CAPABILITIES, playPause: true, next: true, previous: true, metadata: true, album: true },
    },
  };
}

function announce() {
  if (!phone || !desktop || !desktopReady) return;
  const epoch = config.epoch;
  if (announcedEpoch === epoch) return;
  announcedEpoch = epoch;
  const available = { type: 'lan.available', ...(config.epochOnAvailable ? { epoch } : {}) };
  const state = initialState(epoch);
  if (config.stateFirst) {
    send(phone, state);
    send(phone, available);
  } else {
    send(phone, available);
    setTimeout(() => {
      if (phone && desktop && config.epoch === epoch && announcedEpoch === epoch) send(phone, state);
    }, config.stateDelay);
  }
}

function onDesktopClose(ws) {
  if (ws !== desktop) return;
  desktop = undefined;
  desktopReady = false;
  events.push('desktop.close');
  if (phone) {
    send(phone, { type: 'presence.update', deviceId: 'test_desktop', online: false });
    if (activePeerId) send(phone, { type: 'lan.close', peerId: activePeerId });
  }
  activePeerId = null;
  phoneLanPending = false;
  announcedEpoch = 0;
}

function onFrame(ws, message) {
  const type = message.type;
  events.push(type);
  if (type === 'cloud.ping') { send(ws, { type: 'cloud.pong' }); return; }
  if (type === 'desktop.hello') {
    desktop = ws;
    config.epoch = ++epochCounter;
    desktopReady = false;
    send(ws, {
      type: 'hello.ack', role: 'desktop', serverTime: Date.now(), heartbeatIntervalMs: 25000,
      cloudVersion: 1, lanVersion: 1, epoch: config.epoch,
    });
    send(ws, { type: 'cloud.subscription', active: true });
    if (phone) send(phone, { type: 'presence.update', deviceId: 'test_desktop', online: true });
    return;
  }
  if (type === 'mobile.hello') {
    phone = ws;
    send(ws, {
      type: 'hello.ack', role: 'mobile', serverTime: Date.now(), heartbeatIntervalMs: 25000,
      cloudVersion: 1, lanVersion: 1, epoch: 0,
    });
    send(ws, { type: 'presence.update', deviceId: 'test_desktop', online: Boolean(desktop) });
    announce();
    return;
  }
  if (ws === desktop) {
    switch (type) {
      case 'desktop.lan.ready':
        desktopReady = true;
        announce();
        return;
      case 'desktop.lan.offer':
        if (!desktopReady || !phone || message.peerId !== activePeerId) return;
        send(phone, { type: 'lan.offer', peerId: message.peerId, sdp: message.sdp });
        return;
      case 'desktop.command.result':
        if (fallback) send(phone, { type: 'command.result', result: message.result });
        return;
      case 'desktop.state':
        if (fallback) send(phone, { type: 'state.update', epoch: config.epoch, state: message.state });
        return;
      default:
        return;
    }
  }
  if (ws === phone) {
    switch (type) {
      case 'mobile.lan.open':
        if (!desktop || !desktopReady) return;
        phoneLanPending = true;
        activePeerId = 'peer_' + String(++peerCounter).padStart(16, '0');
        send(desktop, { type: 'lan.open', peerId: activePeerId, bindingId: 'binding_fixture' });
        return;
      case 'mobile.lan.close':
        phoneLanPending = false;
        if (desktop && (!message.peerId || message.peerId === activePeerId))
          send(desktop, { type: 'lan.close', peerId: message.peerId ?? activePeerId });
        if (!message.peerId || message.peerId === activePeerId) activePeerId = null;
        return;
      case 'mobile.lan.answer':
        if (desktop && message.peerId === activePeerId)
          send(desktop, { type: 'lan.answer', peerId: message.peerId, sdp: message.sdp });
        return;
      case 'mobile.command':
        cloudCommands.push(message.command.name);
        assert.ok(fallback, 'Unexpected mobile command over the relay: ' + message.command.name);
        if (desktop)
          send(desktop, {
            type: 'command.relay', command: message.command, epoch: config.epoch,
            deadline: Date.now() + 5000, bindingId: 'binding_fixture',
          });
        return;
      default:
        return;
    }
  }
}
sockets.on('connection', ws => {
  ws.on('message', raw => {
    try { onFrame(ws, JSON.parse(raw.toString())); }
    catch (error) { failure = error; }
  });
  ws.on('close', () => onDesktopClose(ws));
});

const browser = await puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--disable-gpu', '--mute-audio', '--disable-background-networking'],
});

async function newPage(context) {
  const page = await context.newPage();
  page.on('pageerror', error => { failure = error; });
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto(origin);
  return page;
}

async function pageWait(page, predicate, label, timeout = 10000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (failure) throw failure;
    if (await page.evaluate(predicate)) return;
    await sleep(30);
  }
  throw Error('Timeout waiting for ' + label + '; events=' + events.join(','));
}

async function nodeWait(predicate, label, timeout = 8000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (failure) throw failure;
    if (predicate()) return;
    await sleep(20);
  }
  throw Error('Timeout waiting for ' + label + '; events=' + events.join(','));
}

async function verifyNextDirect(page) {
  fallback = true;
  await page.evaluate(() => client.sendCommand('next'));
  await pageWait(page, () => client.getState().playback?.track?.title === 'Fixture 1', 'next read-back');
  await sleep(250);
  assert.deepEqual(executed.map(entry => entry.name), ['next'], 'next must execute once');
  assert.deepEqual(cloudCommands, [], 'direct success must not send commands over the relay');
  assert.equal(await page.evaluate(() => Boolean(client.lan?.lastPong)), true, 'direct channel must be active');
}

async function runScenario(name, overrides, body) {
  resetState(overrides);
  const context = await browser.createBrowserContext();
  let child;
  const startDesktop = async () => {
    child = spawn('dotnet', [fixtureDll, String(port)], {
      stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
    });
    child.once('error', error => { failure = error; });
    createInterface({ input: child.stdout }).on('line', line => {
      if (line.startsWith('{')) {
        try { executed.push(JSON.parse(line)); } catch (error) { failure = error; }
      }
    });
    await nodeWait(() => Boolean(desktop), 'desktop fixture connection');
  };
  const stopDesktop = async () => {
    if (!child || child.exitCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    await nodeWait(() => !desktop, 'desktop fixture disconnect');
  };
  try {
    const page = await newPage(context);
    await body({ page, startDesktop, stopDesktop });
    if (failure) throw failure;
    console.log('PASS', name);
  } catch (error) {
    console.error('Ordering scenario failed:', name, 'events:', events.join(','));
    throw error;
  } finally {
    if (child?.exitCode === null) child.kill();
    await context.close();
    for (const ws of sockets.clients) ws.terminate();
    await sleep(30);
  }
}

try {
  await runScenario('state before LAN ready (no epoch on notice)', {
    stateFirst: true, epochOnAvailable: false,
  }, async ({ page, startDesktop }) => {
    await startDesktop();
    await pageWait(page, () => client.getState().playback?.track?.title === 'Fixture 0', 'initial state');
    await pageWait(page, () => Boolean(client.lan?.lastPong), 'direct pong');
    await verifyNextDirect(page);
  });

  await runScenario('LAN ready before state (no epoch on notice)', {
    stateFirst: false, stateDelay: 60, epochOnAvailable: false,
  }, async ({ page, startDesktop }) => {
    await startDesktop();
    await pageWait(page, () => client.getState().playback?.track?.title === 'Fixture 0', 'initial state');
    await pageWait(page, () => Boolean(client.lan?.lastPong), 'direct pong after delayed state');
    await verifyNextDirect(page);
  });

  await runScenario('LAN ready before state with desktop epoch on notice', {
    stateFirst: false, stateDelay: 60, epochOnAvailable: true,
  }, async ({ page, startDesktop }) => {
    await startDesktop();
    await pageWait(page, () => client.getState().playback?.track?.title === 'Fixture 0', 'initial state');
    await pageWait(page, () => Boolean(client.lan?.lastPong), 'direct pong with epoch notice');
    await verifyNextDirect(page);
  });

  await runScenario('phone online before desktop starts', {
    stateFirst: false, stateDelay: 60, epochOnAvailable: true,
  }, async ({ page, startDesktop }) => {
    await pageWait(page, () => client.getState().link === 'online', 'phone online before desktop');
    assert.equal(await page.evaluate(() => client.getState().deviceOnline), false);
    await startDesktop();
    await pageWait(page, () => client.getState().playback?.track?.title === 'Fixture 0', 'state after desktop start');
    await pageWait(page, () => Boolean(client.lan?.lastPong), 'direct pong after desktop start');
    await verifyNextDirect(page);
  });

  await runScenario('desktop restart keeps same phone and reconnects LAN', {
    stateFirst: false, stateDelay: 60, epochOnAvailable: true,
  }, async ({ page, startDesktop, stopDesktop }) => {
    await startDesktop();
    await pageWait(page, () => client.getState().playback?.track?.title === 'Fixture 0', 'initial state');
    await pageWait(page, () => Boolean(client.lan?.lastPong), 'initial direct pong');
    await page.evaluate(() => { window.__oldPong = client.lan.lastPong; });
    const oldEpoch = await page.evaluate(() => client.getState().playback?.seq ?? 0);
    void oldEpoch;
    await stopDesktop();
    await pageWait(page, () => client.getState().deviceOnline === false, 'desktop offline notice');
    await startDesktop();
    await pageWait(page, () => client.getState().deviceOnline === true &&
      client.getState().playback?.track?.title === 'Fixture 0', 'state after desktop restart');
    await pageWait(page, () => Boolean(client.lan?.lastPong) && client.lan.lastPong > window.__oldPong,
      'new direct pong after desktop restart', 15000);
    await verifyNextDirect(page);
  });

  console.log('PASS LAN ordering and desktop lifecycle regression passed');
} finally {
  await browser.close();
  for (const ws of sockets.clients) ws.terminate();
  sockets.close();
  httpServer.close();
}
