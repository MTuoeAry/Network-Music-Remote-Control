/**
 * 入口异常时的外壳回退检查（真实 Edge）。
 *
 * 背景：隧道没连上时，Cloudflare 对公网域名返回 1033（HTTP 530）错误页。
 * 旧实现里 Service Worker 只处理「网络失败」，5xx 响应会原样展示，
 * 用户看到的是 Cloudflare 错误页，像是「链接打不开」，也看不到应用自己的重试状态。
 *
 * 断言：
 * 1. 导航请求返回 530 时，页面渲染的是应用外壳（状态条存在），不是错误页；
 * 2. 外壳里的状态文案是「正在重试 / 正在连接」这类可自愈的提示。
 *
 * 用法：node tools/check-entry-fallback.mjs [输出目录]
 */

import puppeteer from 'puppeteer-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, mkdirSync } from 'node:fs';
import { extname, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const outDir = process.argv[2] ?? './tmp-entry-fallback';
mkdirSync(outDir, { recursive: true });

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../apps/web/dist');
const PORT = 8790;

if (!existsSync(join(dist, 'index.html'))) {
  console.error('缺少 apps/web/dist，请先 npm run build --workspace=@nmrc/web');
  process.exit(1);
}

/** false = 正常提供静态文件；true = 模拟隧道断开时 Cloudflare 的 530 错误页。 */
let broken = false;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);

  // 测试用开关：切换成 530 错误页
  if (url.pathname === '/__break') {
    broken = true;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('broken');
    return;
  }

  if (broken) {
    res.writeHead(530, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!DOCTYPE html><title>Cloudflare 1033</title><h1>Argo Tunnel error 1033</h1>');
    return;
  }

  const relative = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\/+/, '');
  const file = join(dist, relative);
  if (!existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  res.end(await readFile(file));
});

await new Promise((done) => server.listen(PORT, '127.0.0.1', done));

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

// 伪造一份已绑定凭证：本检查只关心外壳能否渲染，不依赖真实授权
await page.evaluateOnNewDocument(() => {
  try {
    localStorage.setItem('nmrc.bindingToken', 'test-token-for-shell-fallback');
    localStorage.setItem('nmrc.deviceName', '测试电脑');
  } catch {
    /* 忽略 */
  }
});

let failed = false;
const fail = (message) => {
  failed = true;
  console.error('FAIL ' + message);
};

try {
  // 首次加载：安装并激活 Service Worker，缓存应用外壳
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle2', timeout: 20000 });
  await page.evaluate(async () => {
    if ('serviceWorker' in navigator) await navigator.serviceWorker.ready;
  });

  // 再加载一次：此时页面已受 Service Worker 控制，脚本等静态资源会被写入缓存。
  // 真实用户至少打开过一次，才会遇到「隧道断开后再打开」的场景。
  await page.reload({ waitUntil: 'networkidle2' });
  await new Promise((done) => setTimeout(done, 1500));

  // 切成 530：模拟隧道断开时 Cloudflare 的错误页。
  // 用 fetch 而不是导航：导航请求会被 Service Worker 当成外壳缓存下来。
  await page.evaluate(() => fetch('/__break').then((r) => r.text()));
  await new Promise((done) => setTimeout(done, 500));

  // 再打开页面：必须拿到缓存的外壳
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await new Promise((done) => setTimeout(done, 2500));

  const result = await page.evaluate(() => ({
    hasStatusbar: !!document.querySelector('.statusbar'),
    text: document.body.innerText.replace(/\s+/g, ' ').trim(),
    hasCloudflareError: /1033|Argo Tunnel error/i.test(document.body.innerText),
  }));

  console.log('RESULT=' + JSON.stringify(result));
  await page.screenshot({ path: join(outDir, 'fallback.png') });

  if (!result.hasStatusbar) fail('530 时没有渲染应用外壳（状态条缺失）');
  if (result.hasCloudflareError) fail('页面仍是 Cloudflare 1033 错误页');
  if (!/正在连接|连不上|正在重试/.test(result.text)) fail('没有显示可自愈的连接提示：' + result.text.slice(0, 80));
} catch (error) {
  fail('异常：' + error.message);
} finally {
  await browser.close();
  server.close();
}

if (failed) process.exit(1);
console.log('PASS 入口异常时回退应用外壳并显示重试提示');
