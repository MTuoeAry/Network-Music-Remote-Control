/** Local cloud bundle + real service worker. No production device or network. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { once } from 'node:events';
import puppeteer from 'puppeteer-core';
import { WebSocketServer } from 'ws';

const dir = join(import.meta.dirname, '../apps/web/dist-cloud');
const html = readFileSync(join(dir, 'index.html'), 'utf8');
const worker = readFileSync(join(dir, 'sw.js'), 'utf8');
const entry = html.match(/src="(\/assets\/index-[^"]+\.js)"/)[1];
const files = new Map();
for (const prefix of ['', 'assets/']) {
  for (const file of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    if (file.isFile()) files.set('/' + prefix + file.name, readFileSync(join(dir, prefix, file.name)));
  }
}
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
let build = 'one';
let missing = false;
let slowNavigation = false;
let failed = 0;
let sessions = 0;
const unexpected = [];
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path.startsWith('/api/')) {
    if (path !== '/api/session' || req.method !== 'GET' || req.headers.cookie !== 'device=fixture') {
      unexpected.push(path);
      return res.writeHead(401).end();
    }
    sessions++;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ deviceName: '测试电脑', bindingId: 'fixture' }));
  }
  let bytes = files.get(path);
  if (path === '/') bytes = html.replace(entry, '/assets/index-' + build + '.js');
  if (path === '/sw.js') bytes = worker.replace(/nmrc-cloud-[a-f0-9]+/, 'nmrc-cloud-' + build);
  if (path === '/assets/index-' + build + '.js') {
    if (missing) { failed++; return res.writeHead(503).end(); }
    bytes = files.get(entry);
  }
  if (!bytes) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': mime[extname(path)] || 'text/html', 'Cache-Control': 'no-store' });
  if (slowNavigation && req.url === '/?diag=0') return setTimeout(() => res.end(bytes), 3500);
  res.end(bytes);
});
const ws = new WebSocketServer({ server });
ws.on('connection', socket => socket.on('message', data => {
  const msg = JSON.parse(data);
  if (msg.type === 'mobile.hello') {
    socket.send(JSON.stringify({ type: 'hello.ack', role: 'mobile', serverTime: Date.now(), heartbeatIntervalMs: 25000 }));
    socket.send(JSON.stringify({ type: 'presence.update', deviceId: 'test', online: true }));
  }
}));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--disable-background-networking', '--mute-audio'],
});
try {
  const page = await browser.newPage();
  page.on('pageerror', e => unexpected.push(e.message));
  page.setDefaultTimeout(9000);
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await browser.setCookie({ name: 'device', value: 'fixture', url: origin, httpOnly: true });
  await page.goto(origin + '/?diag=0');
  await page.waitForFunction(() => navigator.serviceWorker.controller && document.querySelector('.player-screen'));
  const notice = '.shell-update';
  assert.equal(await page.$(notice), null);
  console.log('PASS first activation does not prompt');
  build = 'broken';
  missing = true;
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    await reg.update();
    const installing = reg.installing;
    if (installing) await new Promise(resolve => installing.addEventListener('statechange', () => {
      if (installing.state === 'redundant') resolve();
    }));
  });
  assert.ok(failed > 0);
  assert.equal(await page.$(notice), null);
  console.log('PASS missing asset keeps previous controller without a prompt');

  build = 'two';
  missing = false;
  const other = await browser.newPage();
  await other.bringToFront();
  await page.waitForFunction(() => document.hidden, { polling: 100 });
  await page.bringToFront();
  await page.waitForSelector(notice, { visible: true });
  assert.equal(await page.$$eval(notice, nodes => nodes.length), 1);
  assert.equal(sessions, 1);
  assert.ok(await page.$('script[src="/assets/index-one.js"]'));
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  console.log('PASS foreground detects complete update without forced reload');
  await Promise.all([page.waitForNavigation(), page.click(notice)]);
  await page.waitForSelector('.player-screen');
  assert.ok(await page.$('script[src="/assets/index-two.js"]'));
  assert.equal(new URL(page.url()).search, '?diag=0');
  assert.equal(await page.evaluate(() => localStorage.getItem('nmrc.bindingToken')), '@cookie');
  assert.equal(sessions, 2);
  assert.equal(await page.$(notice), null);
  assert.deepEqual(unexpected, []);
  console.log('PASS one tap loads new bundle with original session and URL');

  // Slow navigation returns the previous cached shell while the new worker installs.
  build = 'three';
  slowNavigation = true;
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.ok(await page.$('script[src="/assets/index-two.js"]'));
  await page.waitForSelector(notice, { visible: true });
  slowNavigation = false;
  await Promise.all([page.waitForNavigation(), page.click(notice)]);
  await page.waitForSelector('.player-screen');
  assert.ok(await page.$('script[src="/assets/index-three.js"]'));
  assert.equal(await page.$(notice), null);
  assert.deepEqual(unexpected, []);
  console.log('PASS slow cached navigation offers the downloaded update and preserves binding');
} finally {
  await browser.close();
  ws.close();
  server.close();
}
