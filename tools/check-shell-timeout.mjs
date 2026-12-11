/** 限时导航回归：隔离 HTTP 服务与真实 Edge，不连接真实后端、不创建授权。 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import puppeteer from 'puppeteer-core';

const root = resolve(import.meta.dirname, '..');
const dist = join(root, 'apps/web/dist');
const output = resolve(process.argv[2] ?? join(root, '.temp/shell-timeout-checks'));
mkdirSync(output, { recursive: true });

// 读成快照，其他并行任务后续构建 dist 不会改变本次浏览器加载的资源。
const files = new Map();
function snapshot(directory, prefix = '') {
  for (const file of readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix + file.name;
    if (file.isDirectory()) snapshot(join(directory, file.name), relative + '/');
    else files.set('/' + relative, readFileSync(join(directory, file.name)));
  }
}
snapshot(dist);
files.set('/sw.js', readFileSync(join(root, 'apps/web/public/sw.js')));
assert.ok(files.has('/index.html'), 'Build apps/web before this check');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
let mode = 'healthy';
let revision = 'one';
let unavailableAsset = false;
let workerRevision = 'v4';
let compressed = false;
let privateRequests = 0;
let hungRequests = 0;
let abortedRequests = 0;
const pending = new Set();
const failures = [];
const observations = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/api/') || url.pathname === '/manifest.webmanifest') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ request: ++privateRequests }));
    return;
  }
  // Service Worker 转发带 signal 的导航请求时，Edge 会将网络侧 mode 变为 same-origin。
  // 安装的 cache.addAll('/') 是 cors，正常安装后只对根页面请求模拟卡住。
  const navigating = url.pathname === '/' && req.headers['sec-fetch-mode'] !== 'cors';
  if (navigating && (mode === 'hung' || mode === 'partial')) {
    hungRequests++;
    pending.add(res);
    res.on('close', () => { pending.delete(res); abortedRequests++; });
    if (mode === 'partial') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.write('<!doctype html><html><title>incomplete network response</title>');
    }
    return;
  }
  const send = () => {
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    let data = files.get(path);
    if (!data) { res.writeHead(404); res.end(); return; }
    if (path === '/sw.js') data = Buffer.from(data.toString().replace("const CACHE = 'nmrc-shell-v4'", `const CACHE = 'nmrc-shell-${workerRevision}'`));
    if (path === '/index.html') data = Buffer.from(data.toString().replace('</head>', `<meta name="shell-revision" content="${revision}">${unavailableAsset ? '<script src="/assets/unavailable-build-entry.js"></script>' : ''}</head>`));
    const headers = { 'Content-Type': MIME[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (path === '/index.html' && compressed) {
      data = gzipSync(data);
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = String(data.length);
    }
    res.writeHead(200, headers);
    res.end(data);
  };
  if (navigating && mode === 'slow') {
    const timeout = setTimeout(send, 3500);
    res.on('close', () => clearTimeout(timeout));
  } else send();
});
server.on('upgrade', (_req, socket) => socket.destroy());
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
let browser;

try {
  browser = await puppeteer.launch({ executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.on('pageerror', (error) => failures.push(error.message));
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.goto(base, { waitUntil: 'networkidle2' });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  const installed = await page.evaluate(async () => {
    const cache = await caches.open('nmrc-shell-v4');
    const assetUrls = [...document.querySelectorAll('script[src],link[rel="stylesheet"]')].map((el) => el.src || el.href);
    return Promise.all(assetUrls.map(async (url) => !!await cache.match(url)));
  });
  assert.ok(installed.length >= 2 && installed.every(Boolean), 'install must cache main JS/CSS before activation');
  console.log('PASS: install caches HTML and its main JS/CSS before activation');
  await page.reload({ waitUntil: 'networkidle2' });
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true);
  await page.waitForSelector('.screen');

  const launchFor = (entry) => base + '/?entry=' + entry + '#access=ABCDEFGHIJKLMNOPQRSTUVWX';
  let launch = launchFor('hung');
  mode = 'hung';
  let started = Date.now();
  await page.goto(launch, { waitUntil: 'domcontentloaded', timeout: 6000 });
  await page.waitForSelector('.screen', { timeout: 2000 });
  let elapsed = Date.now() - started;
  assert.ok(elapsed >= 1700 && elapsed < 5000, `cached shell took ${elapsed}ms`);
  assert.ok(hungRequests > 0, 'test must really leave a navigation request pending');
  assert.equal(page.url(), launch, 'cached response must preserve query and personal fragment');
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="shell-revision"]')?.content), 'one');
  console.log(`PASS: hung navigation shows cached shell in ${elapsed}ms and preserves personal URL`);
  observations.push({ check: 'cached shell, hung headers', elapsedMs: elapsed });

  mode = 'slow';
  revision = 'two';
  launch = launchFor('slow');
  started = Date.now();
  await page.goto(launch, { waitUntil: 'domcontentloaded', timeout: 6000 });
  elapsed = Date.now() - started;
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="shell-revision"]')?.content), 'one');
  await sleep(2200);
  const cached = await page.evaluate(async () => (await (await caches.match('/')).text()).includes('content="two"'));
  assert.equal(cached, true, 'late successful network response must update cache');
  console.log('PASS: late network response refreshes cache after cached shell is already displayed');
  observations.push({ check: 'background fresh response', shellElapsedMs: elapsed, cacheUpdated: cached });

  mode = 'healthy';
  unavailableAsset = true;
  revision = 'bad-assets';
  await page.goto(launchFor('bad-assets'), { waitUntil: 'domcontentloaded', timeout: 6000 });
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="shell-revision"]')?.content), 'two');
  assert.equal(await page.evaluate(async () => (await (await caches.match('/')).text()).includes('content="two"')), true);
  console.log('PASS: missing entry asset cannot replace a usable cached shell');

  workerRevision = 'v5-test';
  const failedUpgrade = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update();
    const worker = registration.installing;
    if (!worker) return 'no-install';
    if (worker.state === 'redundant' || worker.state === 'activated') return worker.state;
    return new Promise((resolve) => {
      const timeout = setTimeout(() => resolve('timeout'), 10000);
      worker.addEventListener('statechange', () => {
        if (worker.state === 'redundant' || worker.state === 'activated') { clearTimeout(timeout); resolve(worker.state); }
      });
    });
  });
  assert.equal(failedUpgrade, 'redundant', 'incomplete upgrade must fail installation');
  assert.equal(await page.evaluate(async () => (await caches.keys()).includes('nmrc-shell-v4')), true);
  assert.equal(await page.evaluate(async () => (await (await (await caches.open('nmrc-shell-v4')).match('/')).text()).includes('content="two"')), true);
  console.log('PASS: incomplete worker upgrade preserves the active shell cache');
  unavailableAsset = false;
  workerRevision = 'v4';

  const abortedBefore = abortedRequests;
  mode = 'partial';
  launch = launchFor('partial');
  started = Date.now();
  await page.goto(launch, { waitUntil: 'domcontentloaded', timeout: 6000 });
  elapsed = Date.now() - started;
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="shell-revision"]')?.content), 'two');
  assert.ok(elapsed < 5000, 'hanging body must also fall back within the shell budget');
  await sleep(6500);
  assert.ok(abortedRequests > abortedBefore, 'hard timeout must release the stalled network request');
  console.log('PASS: response with headers but stalled body falls back and is aborted at hard timeout');
  observations.push({ check: 'cached shell, hung body', elapsedMs: elapsed });

  mode = 'healthy';
  revision = 'three';
  launch = launchFor('healthy');
  started = Date.now();
  await page.goto(launch, { waitUntil: 'domcontentloaded', timeout: 6000 });
  elapsed = Date.now() - started;
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="shell-revision"]')?.content), 'three');
  assert.ok(elapsed < 2000, 'healthy navigation should not wait for fallback timer');
  console.log('PASS: healthy navigation immediately uses fresh HTML');

  compressed = true;
  revision = 'compressed';
  const compressedResponse = await page.goto(launchFor('compressed'), { waitUntil: 'domcontentloaded', timeout: 6000 });
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="shell-revision"]')?.content), 'compressed');
  assert.equal(compressedResponse.headers()['content-encoding'], undefined);
  assert.equal(compressedResponse.headers()['content-length'], undefined);
  assert.equal(await page.evaluate(async () => (await (await caches.match('/')).text()).includes('content="compressed"')), true);
  console.log('PASS: gzip navigation renders and caches decoded HTML without stale encoding headers');
  compressed = false;

  const privateResult = await page.evaluate(async () => {
    const first = await (await fetch('/api/health')).json();
    const second = await (await fetch('/api/health')).json();
    await fetch('/manifest.webmanifest');
    const requests = (await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map((r) => r.url)))).flat();
    return { first: first.request, second: second.request, requests };
  });
  assert.notEqual(privateResult.first, privateResult.second);
  assert.equal(privateResult.requests.some((url) => /\/api\/|\/manifest\.webmanifest|[?]entry=|[?]pair=/.test(url)), false);
  console.log('PASS: API/manifest never enter caches; navigation URLs are not cache keys');

  await page.evaluate(async () => { for (const name of await caches.keys()) await caches.delete(name); });
  mode = 'hung';
  launch = launchFor('uncached');
  started = Date.now();
  const response = await page.goto(launch, { waitUntil: 'domcontentloaded', timeout: 11500 });
  elapsed = Date.now() - started;
  assert.equal(response.status(), 503);
  assert.ok(elapsed >= 7500 && elapsed < 11000, `no-cache timeout took ${elapsed}ms`);
  assert.equal(await page.evaluate(() => !!document.querySelector('[data-offline-shell]')), true);
  assert.equal(page.url(), launch);
  assert.equal(await page.evaluate(() => localStorage.getItem('nmrc.bindingToken')), 'ABCDEFGHIJKLMNOPQRSTUVWX');
  await page.screenshot({ path: join(output, 'uncached-timeout.png') });
  for (const scheme of ['dark', 'light']) {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
    await page.screenshot({ path: join(output, `uncached-timeout-${scheme}.png`), fullPage: true });
  }
  console.log(`PASS: no cached shell gives a clear retry page after ${elapsed}ms without clearing saved authorization`);
  observations.push({ check: 'no cached shell', elapsedMs: elapsed, status: response.status() });

  mode = 'healthy';
  revision = 'four';
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 6000 }), page.click('#retry')]);
  assert.equal(page.url(), launch, 'retry must retain personal fragment');
  assert.equal(await page.evaluate(() => document.querySelector('meta[name="shell-revision"]')?.content), 'four');
  assert.equal(failures.length, 0, failures.join(';'));
  console.log('PASS: retry loads recovered network and preserves personal URL');
  writeFileSync(join(output, 'results.json'), JSON.stringify({ checksPassed: 11, observations, browserErrors: failures }, null, 2));
} finally {
  await browser?.close();
  for (const response of pending) response.destroy();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
