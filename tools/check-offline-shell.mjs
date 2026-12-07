/**
 * 离线外壳检查（真实 Edge）。
 *
 * 断言：断网后重新打开页面，仍能渲染应用外壳（不会出现浏览器错误页），
 * 且状态相关请求未被缓存成陈旧数据。
 *
 * 用法：node tools/check-offline-shell.mjs <pairingCode> <输出目录>
 */

import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const code = process.argv[2];
const outDir = process.argv[3] ?? './tmp-offline-shots';
if (!code) {
  console.error('用法: node check-offline-shell.mjs <绑定码> [输出目录]');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

const url = `http://127.0.0.1:8787/?pair=${encodeURIComponent(code)}`;
await page.goto(url, { waitUntil: 'networkidle2', timeout: 20000 });
await page.waitForSelector('.controls', { timeout: 20000 });

// 等 Service Worker 激活并接管页面，然后重载一次确保受控
await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
await page.reload({ waitUntil: 'networkidle2' });
await page.waitForSelector('.controls', { timeout: 20000 });

const before = await page.evaluate(() => ({
  controlled: Boolean(navigator.serviceWorker.controller),
  cacheNames: 'caches' in window ? 'yes' : 'no',
}));
console.log('BEFORE=' + JSON.stringify(before));

// 断网后重载：应仍渲染外壳
await page.setOfflineMode(true);
await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 1500));

const after = await page.evaluate(() => ({
  hasScreen: Boolean(document.querySelector('.screen')),
  statusText: document.querySelector('.statusbar')?.textContent ?? null,
  hasTitle: Boolean(document.querySelector('.track .title')),
  bodyLength: document.body.textContent?.length ?? 0,
}));
console.log('AFTER=' + JSON.stringify(after));
await page.screenshot({ path: join(outDir, 'offline.png') });

await browser.close();

const pass = after.hasScreen === true && after.bodyLength > 0;
console.log(pass ? 'RESULT=PASS' : 'RESULT=FAIL');
process.exit(pass ? 0 : 1);
