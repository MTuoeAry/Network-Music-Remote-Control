/** Browser regression for interrupted cloud sessions. Bind only to localhost and use synthetic devices. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { WebSocketServer } from 'ws';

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
  bundle: true, write: false, format: 'iife', platform: 'browser',
})).outputFiles[0].text;

const mobileApp = (await build({
  entryPoints: ['apps/web/src/main.ts'], define: { __CLOUD_RELAY__: 'true' },
  loader: { '.css': 'empty' }, bundle: true, write: false, format: 'iife', platform: 'browser',
})).outputFiles[0].text;

let service;
const server = createServer((req, res) => {
  if (req.url === '/screen') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end('<!doctype html><div id="app"></div><script src="/app.js"></script>');
  }
  if (req.url === '/app.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
    return res.end(mobileApp);
  }
  if (req.url === '/api/pair' && req.method === 'POST') {
    service.pairs++;
    service.issueCode = () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ verifyCode: '593128', expiresAt: Date.now() + 30000 }));
    };
    return;
  }
  if (req.url === '/api/pair/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: 'pending' }));
  }
  if (req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><script src="/module.js"></script>');
  }
  if (req.url === '/module.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    return res.end(script);
  }
  if (req.url !== '/api/session' || req.method !== 'GET') return res.writeHead(404).end();
  const fixture = service;
  const { status, code } = fixture;
  fixture.checks++;
  const reply = () => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(status === 200 ? { deviceName: 'fixture' } : { error: code }));
  };
  if (fixture.hold) fixture.release = reply;
  else reply();
});
const hub = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const fixture = service;
  fixture.attempts++;
  if (fixture.reject) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    return;
  }
  hub.handleUpgrade(req, socket, head, ws => {
    fixture.socket = ws;
    ws.on('message', data => {
      const message = JSON.parse(data);
      if (message.type === 'mobile.hello') {
        fixture.greeted = true;
        ws.send(JSON.stringify({ type: 'hello.ack', role: 'mobile', serverTime: Date.now(), heartbeatIntervalMs: 25000 }));
        ws.send(JSON.stringify({ type: 'presence.update', deviceId: 'test', online: true }));
      }
    });
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const browser = await puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--disable-gpu', '--disable-background-networking', '--mute-audio'],
  headless: true,
});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(test) {
  for (let i = 0; i < 80; i++) {
    if (test()) return;
    await sleep(50);
  }
  assert.fail('Timeout waiting for local fixture, ' + service.attempts + ' upgrades and ' + service.checks + ' session checks');
}
async function scenario(label, action) {
  service = { checks: 0, attempts: 0, status: 200 };
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(4500);
    await page.goto('http://127.0.0.1:' + server.address().port);
    const online = () => page.waitForFunction(() => client.getState().link === 'online' && client.getState().deviceOnline);
    const state = () => page.evaluate(() => ({ ...client.getState(), bound: client.isBound() }));
    const network = available => page.evaluate(value => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value });
      window.dispatchEvent(new Event(value ? 'online' : 'offline'));
    }, available);
    await online();
    assert.equal(service.checks, 1);
    await action({ page, online, state, network });
    assert.deepEqual(errors, []);
    console.log('PASS', label);
  } finally {
    await context.close();
    for (const peer of hub.clients) peer.terminate();
  }
}
try {
  await scenario('offline revocation ends retries even when WebSocket upgrade hides HTTP 401', async ({ state, network }) => {
    await network(false);
    await waitFor(() => hub.clients.size === 0);
    Object.assign(service, { reject: true, status: 401, code: 'INVALID_TOKEN' });
    await network(true);
    await waitFor(() => service.attempts >= 2);
    await sleep(1350);
    const { revoked, bound, link } = await state();
    assert.deepEqual({ revoked, bound, link, attempts: service.attempts, checks: service.checks },
      { revoked: true, bound: false, link: 'idle', attempts: 2, checks: 2 });
  });
  for (const [status, code] of [[200], [503, 'RELAY_UNAVAILABLE'], [401, 'OTHER'], [403, 'ORIGIN_DENIED']]) {
    await scenario('upgrade failure preserves binding on session ' + status + ' ' + (code ?? ''), async ({ online, state }) => {
      Object.assign(service, { reject: true, status, code });
      service.socket.terminate();
      await waitFor(() => service.checks === 2);
      Object.assign(service, { reject: false, status: 200 });
      await online();
      assert.equal((await state()).bound, true);
      assert.equal((await state()).revoked, false);
    });
  }
  await scenario('late invalid-session response cannot invalidate a replacement connection', async ({ page, online, state }) => {
    Object.assign(service, { reject: true, status: 401, code: 'INVALID_TOKEN', hold: true });
    service.socket.terminate();
    await waitFor(() => !!service.release);
    Object.assign(service, { reject: false, status: 200, hold: false });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await online();
    const received = page.waitForResponse(r => r.status() === 401 && r.url().endsWith('/api/session'));
    service.release();
    await received;
    await sleep(100);
    assert.equal((await state()).link, 'online');
    assert.equal((await state()).bound, true);
  });
  await scenario('server revocation notice needs no extra request', async ({ page, state }) => {
    service.socket.send(JSON.stringify({ type: 'revoked', reason: '已撤销授权' }));
    await page.waitForFunction(() => client.getState().revoked);
    assert.equal((await state()).bound, false);
    assert.equal(service.checks, 1);
  });
  // Exercise main.ts as well: the old revoked state must not cover the next confirmation code.
  service = { checks: 0, attempts: 0, pairs: 0, status: 200 };
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(4500);
    const click = text => page.evaluate(label => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label);
      if (!btn) throw new Error('Missing button ' + label);
      btn.click();
    }, text);
    await page.goto('http://127.0.0.1:' + server.address().port + '/screen');
    await waitFor(() => service.greeted);
    service.socket.send(JSON.stringify({ type: 'revoked', reason: '已撤销授权' }));
    await page.waitForFunction(() => document.body.innerText.includes('重新绑定'));
    await click('重新绑定');
    await click('输入绑定码');
    await page.type('input[aria-label="绑定码"]', 'ABC123');
    await click('绑定');
    await waitFor(() => service.pairs === 1);
    const waiting = await page.$eval('#app', el => el.innerText);
    assert.match(waiting, /正在绑定/);
    assert.doesNotMatch(waiting, /已撤销授权|授权已失效/);
    service.issueCode();
    await page.waitForFunction(() => /授权已失效|593128/.test(document.body.innerText));
    const text = await page.$eval('#app', el => el.innerText);
    assert.match(text, /593128/);
    assert.doesNotMatch(text, /授权已失效/);
    assert.equal(service.attempts, 1, '确认之前不能建立新的遥控连接');
    console.log('PASS confirmation code remains visible after choosing rebind');
  } finally {
    await context.close();
  }
} finally {
  await browser.close();
  for (const peer of hub.clients) peer.terminate();
  hub.close();
  server.close();
}
