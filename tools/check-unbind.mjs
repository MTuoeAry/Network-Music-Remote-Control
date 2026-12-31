/**
 * 移动端「解除绑定」端到端检查（真实 Edge）。
 *
 * 断言：主界面存在解绑入口 → 点击后出现两步确认 → 确认后回到首次引导，
 * 且 localStorage 中的绑定凭证被清除。同时截图留证。
 *
 * 用法：node tools/check-unbind.mjs <pairingCode> <输出目录>
 */

import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const code = process.argv[2];
const outDir = process.argv[3] ?? './tmp-unbind-shots';
if (!code) {
  console.error('用法: node check-unbind.mjs <绑定码> [输出目录]');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

const url = `http://127.0.0.1:8787/?pair=${encodeURIComponent(code)}`;
const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
page.on('pageerror', (err) => console.log('PAGE_ERROR ' + err.message));

await page.goto(url, { waitUntil: 'networkidle2', timeout: 20000 });
await page.waitForSelector('.controls', { timeout: 20000 });

await page.tap('.device-control');
await page.waitForSelector('.connection-sheet[open]');
const before = await page.evaluate(() => ({
  footerText: document.querySelector('.footer')?.textContent ?? '',
  bound: Boolean(localStorage.getItem('nmrc.bindingToken')),
  screenTitle: document.querySelector('.track .title')?.textContent ?? null,
}));
console.log('BEFORE=' + JSON.stringify(before));
await page.screenshot({ path: join(outDir, 'before-unbind.png') });

await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.footer .link-btn')].find((b) => b.textContent === '解除绑定');
  btn?.click();
});
await new Promise((r) => setTimeout(r, 300));

const confirmState = await page.evaluate(() => ({
  text: document.querySelector('.unbind-confirm')?.textContent ?? '',
  hasDanger: Boolean(document.querySelector('.link-btn.danger')),
}));
console.log('CONFIRM=' + JSON.stringify(confirmState));
await page.screenshot({ path: join(outDir, 'confirm-unbind.png') });

// 确认解绑
await page.evaluate(() => document.querySelector('.link-btn.danger')?.click());
await new Promise((r) => setTimeout(r, 1200));

const after = await page.evaluate(() => ({
  heading: document.querySelector('.onboarding-screen h1')?.textContent ?? null,
  bound: Boolean(localStorage.getItem('nmrc.bindingToken')),
  hasStartButton: [...document.querySelectorAll('.onboarding-screen button')].some((b) => b.textContent.trim() === '扫码绑定'),
}));
console.log('AFTER=' + JSON.stringify(after));
await page.screenshot({ path: join(outDir, 'after-unbind.png') });

await browser.close();

const pass =
  before.bound === true &&
  before.footerText.includes('解除绑定') &&
  confirmState.hasDanger === true &&
  after.bound === false &&
  after.hasStartButton === true;

console.log(pass ? 'RESULT=PASS' : 'RESULT=FAIL');
process.exit(pass ? 0 : 1);
