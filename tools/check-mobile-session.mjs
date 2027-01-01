/** Browser checks for cloud epoch/device isolation and rebinding to another computer. */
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
      import { LanLink } from './apps/web/src/lan';
      import { enableCloudStorage } from './apps/web/src/storage';
      enableCloudStorage();
      window.LanLink = LanLink;
      const client = new RemoteClient(location.origin, true);
      window.client = client;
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

const service = {
  epoch: 9, deviceId: 'dev_A', deviceName: '电脑A', seq: 10, title: 'Song A',
  sockets: new Set(), pairs: 0,
  greet(ws) {
    const send = message => ws.send(JSON.stringify(message));
    send({ type: 'hello.ack', role: 'mobile', serverTime: Date.now(), heartbeatIntervalMs: 25000,
      cloudVersion: 1, epoch: this.epoch });
    send({ type: 'presence.update', deviceId: this.deviceId, online: true });
    send({ type: 'state.update', epoch: this.epoch, state: state(this.seq, this.title) });
  },
  push(message) {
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
  if (req.url === '/api/pair' && req.method === 'POST') {
    req.resume();
    service.pairs++;
    return json(200, { verifyCode: '123456', expiresAt: Date.now() + 15000 });
  }
  if (req.url === '/api/pair/status' && req.method === 'GET') {
    return json(200, { status: 'approved', deviceName: service.deviceName });
  }
  if (req.url === '/api/session' && req.method === 'GET') {
    return json(200, { deviceName: service.deviceName });
  }
  if (req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><script src="/module.js"></script>');
  }
  res.writeHead(404).end();
});
const hub = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  hub.handleUpgrade(req, socket, head, ws => {
    service.sockets.add(ws);
    ws.on('close', () => service.sockets.delete(ws));
    ws.on('message', raw => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      if (message.type === 'mobile.hello') service.greet(ws);
    });
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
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
  await page.goto(origin);
  const wait = async (predicate, label, timeout = 8000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (await page.evaluate(predicate)) return;
      await sleep(40);
    }
    throw Error('Timeout waiting for ' + label);
  };
  await wait(() => client.getState().playback?.track?.title === 'Song A' &&
    client.getState().link === 'online', 'computer A initial state');
  assert.equal(await page.evaluate(() => client.getState().playback.seq), 10);

  service.push({ type: 'state.update', epoch: 9, state: state(5, 'Stale Cloud') });
  await sleep(120);
  assert.equal(await page.evaluate(() => client.getState().playback.track.title), 'Song A',
    'a lower-seq cloud copy must not overwrite the current state');
  service.push({ type: 'state.update', epoch: 9, state: state(11, 'Song A2') });
  await wait(() => client.getState().playback?.track?.title === 'Song A2', 'newer state');
  console.log('PASS same-epoch lower sequence cloud copy does not overwrite newer state');

  await page.evaluate(() => { window.oldSocket = client.socket; });
  service.push({ type: 'lan.available' });
  await wait(() => Boolean(client.lan), 'LAN link on computer A');
  await page.evaluate(() => { window.oldLan = client.lan; });

  const wsA = [...service.sockets][0];
  wsA.send(JSON.stringify({ type: 'revoked', reason: '授权已撤销' }));
  wsA.close(4003, 'REVOKED');
  await wait(() => client.getState().revoked && !client.isBound(), 'revoked on computer A');

  Object.assign(service, { epoch: 1, deviceId: 'dev_B', deviceName: '电脑B', seq: 1, title: 'Song B' });
  const bound = await page.evaluate(() => client.bind('CODE123', '手机'));
  assert.equal(bound.ok, true, 'rebinding to computer B must succeed');
  await wait(() => client.getState().link === 'online' &&
    client.getState().playback?.track?.title === 'Song B' &&
    client.getState().deviceName === '电脑B', 'computer B epoch 1 state');
  assert.equal(await page.evaluate(() => client.getState().playback.seq), 1);
  assert.equal(service.pairs, 1);
  console.log('PASS rebinding from computer A epoch 9 to computer B epoch 1 accepts lower epoch');

  service.push({ type: 'lan.available' });
  await wait(() => Boolean(client.lan) && client.lan !== window.oldLan, 'fresh LAN link on computer B');
  const lanFrame = (epoch, next) => JSON.stringify({ type: 'state.update', epoch, state: next });
  const acceptLan = await page.evaluate((frame) =>
    client.receiveLan(client.lan, frame), lanFrame(1, state(5, 'LAN B5')));
  assert.equal(acceptLan, undefined);
  await wait(() => client.getState().playback?.track?.title === 'LAN B5' &&
    client.getState().playback.seq === 5, 'current epoch LAN state');
  service.push({ type: 'state.update', epoch: 1, state: state(3, 'Cloud B3') });
  await sleep(120);
  assert.equal(await page.evaluate(() => client.getState().playback.track.title), 'LAN B5',
    'a slower cloud copy must not overwrite a newer LAN snapshot');
  service.push({ type: 'state.update', epoch: 0, state: state(99, 'Bad Epoch') });
  await sleep(120);
  assert.equal(await page.evaluate(() => client.getState().playback.track.title), 'LAN B5',
    'an invalid epoch state must be rejected');
  console.log('PASS same-epoch low-seq cloud copy and invalid epoch state are rejected');

  // A desktop reconnect increments the epoch on the same phone socket.
  service.push({ type: 'state.update', epoch: 2, state: state(1, 'Song B2') });
  await wait(() => client.getState().playback?.track?.title === 'Song B2' &&
    client.getState().playback.seq === 1, 'new desktop epoch on same socket');
  service.push({ type: 'state.update', epoch: 1, state: state(9, 'Old Epoch') });
  await sleep(120);
  assert.equal(await page.evaluate(() => client.getState().playback.track.title), 'Song B2',
    'a lower epoch state must not roll back a newer desktop session');
  console.log('PASS newer desktop epoch resets state and lower epoch state is rejected');

  await page.evaluate(frame => client.receiveLan(window.oldLan, frame), lanFrame(1, state(99, 'Old Link')));
  await page.evaluate(frame => client.receiveLan(client.lan, frame), lanFrame(9, state(99, 'Old Epoch LAN')));
  await page.evaluate(frame => window.oldSocket.onmessage?.({ data: frame }), lanFrame(2, state(100, 'Old Socket')));
  await sleep(120);
  assert.equal(await page.evaluate(() => client.getState().playback.track.title), 'Song B2',
    'late frames from an old socket or old direct link must be rejected');
  service.push({ type: 'state.update', epoch: 2, state: state(2, 'Song B3') });
  await wait(() => client.getState().playback?.track?.title === 'Song B3', 'current connection still works');
  console.log('PASS late old-socket and old-direct-link frames cannot change current state');

  const offerSdp = [
    'v=0',
    'o=- 1 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    'a=candidate:1 1 udp 2122260223 192.168.1.2 50000 typ host',
    'a=end-of-candidates',
    '',
  ].join('\r\n');
  const lanResult = await page.evaluate(async offer => {
    const Real = window.RTCPeerConnection;
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    try {
      window.RTCPeerConnection = class { constructor() { throw new DOMException('denied', 'NotAllowedError'); } };
      const denied = [];
      const link = new window.LanLink(frame => { denied.push(frame.type); return true; }, () => {});
      link.handle({ type: 'lan.available' });
      link.handle({ type: 'lan.offer', peerId: 'peer_denied', sdp: offer });
      await sleep(1800);
      const retried = denied.filter(type => type === 'mobile.lan.open').length;
      link.close(false);

      window.RTCPeerConnection = class { constructor() { throw new Error('temporary failure'); } };
      const failed = [];
      const retry = new window.LanLink(frame => { failed.push({ type: frame.type, at: performance.now() }); return true; }, () => {});
      retry.handle({ type: 'lan.available' });
      retry.handle({ type: 'lan.offer', peerId: 'peer_failed', sdp: offer });
      await sleep(1900);
      const opens = failed.filter(frame => frame.type === 'mobile.lan.open');
      const delay = opens.length > 1 ? opens[1].at - opens[0].at : 0;
      retry.close(false);
      return { denied, retried, failed: failed.map(frame => frame.type), delay };
    } finally {
      window.RTCPeerConnection = Real;
    }
  }, offerSdp);
  assert.equal(lanResult.retried, 1, 'denied LAN permission must not repeatedly retry');
  assert.ok(lanResult.failed.includes('mobile.lan.close'));
  assert.ok(lanResult.failed.filter(type => type === 'mobile.lan.open').length >= 2,
    'transient LAN failure retries');
  assert.ok(lanResult.delay >= 1000, 'LAN retry is delayed: ' + lanResult.delay);
  console.log('PASS denied LAN permission stops retries; transient failure retries with backoff');

  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  for (const ws of hub.clients) ws.terminate();
  hub.close();
  server.close();
}
