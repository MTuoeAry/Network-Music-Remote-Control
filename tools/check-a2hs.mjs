/**
 * iOS「添加到主屏幕」提示检查（真实 Edge + iPhone UA）。
 *
 * 断言：
 * 1. iPhone Safari（非独立窗口）且已绑定 → 显示提示，且 375×667 下不溢出；
 * 2. 点击关闭后提示消失，并把「已关闭」写入本地存储；
 * 3. 刷新后不再出现。
 *
 * 用法：node tools/check-a2hs.mjs <绑定码> <输出目录>
 */

import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const code = process.argv[2];
const outDir = process.argv[3] ?? './tmp-a2hs-shots';
if (!code) {
  console.error('用法: node check-a2hs.mjs <绑定码> [输出目录]');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const page = await browser.newPage();
await page.setUserAgent(IPHONE_UA);
await page.setViewport({ width: 375, height: 667, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
page.on('pageerror', (err) => console.log('PAGE_ERROR ' + err.message));

await page.goto(`http://127.0.0.1:8787/?pair=${encodeURIComponent(code)}`, {
  waitUntil: 'networkidle2',
  timeout: 20000,
});
await page.waitForSelector('.controls', { timeout: 20000 });

const first = await page.evaluate(() => ({
  hasHint: Boolean(document.querySelector('.a2hs')),
  hintText: document.querySelector('.a2hs-text')?.textContent ?? null,
  docHeight: document.documentElement.scrollHeight,
  viewportHeight: window.innerHeight,
}));
console.log('FIRST=' + JSON.stringify(first));
await page.screenshot({ path: join(outDir, 'hint.png'), fullPage: true });

// 关闭提示
await page.evaluate(() => document.querySelector('.a2hs-close')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
await new Promise((r) => setTimeout(r, 300));

const afterClose = await page.evaluate(() => ({
  hasHint: Boolean(document.querySelector('.a2hs')),
  dismissed: localStorage.getItem('nmrc.a2hsDismissed'),
}));
console.log('CLOSED=' + JSON.stringify(afterClose));

// 刷新后不应再出现
await page.reload({ waitUntil: 'networkidle2' });
await page.waitForSelector('.controls', { timeout: 20000 });
const afterReload = await page.evaluate(() => ({
  hasHint: Boolean(document.querySelector('.a2hs')),
}));
console.log('RELOAD=' + JSON.stringify(afterReload));

await browser.close();

const pass =
  first.hasHint === true &&
  first.docHeight <= first.viewportHeight + 1 &&
  afterClose.hasHint === false &&
  afterClose.dismissed === '1' &&
  afterReload.hasHint === false;

console.log(pass ? 'RESULT=PASS' : 'RESULT=FAIL');
process.exit(pass ? 0 : 1);
