/**
 * 「固定入口」回归检查（真实 Edge）。
 *
 * 用户场景：二维码链接里有一次性绑定码，5 分钟即失效。
 * 已绑定的手机再次打开这条旧链接时，必须直接进入控制页，而不是报「绑定凭证已过期」。
 *
 * 断言：
 * 1. 首次扫码可绑定并进入控制页，地址栏自动去掉 ?pair=；
 * 2. 再次打开「带过期绑定码」的地址，仍直接进入控制页，且令牌未变；
 * 3. 地址栏同样被清理，可把该地址收藏或添加到主屏幕当固定入口。
 *
 * 用法：node tools/check-stable-entry.mjs <绑定码> <输出目录>
 */

import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const code = process.argv[2];
const outDir = process.argv[3] ?? './tmp-entry-shots';
if (!code) {
  console.error('用法: node check-stable-entry.mjs <绑定码> [输出目录]');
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
page.on('pageerror', (err) => console.log('PAGE_ERROR ' + err.message));

const origin = 'http://127.0.0.1:8787';

// 1. 首次扫码
await page.goto(`${origin}/?pair=${encodeURIComponent(code)}`, { waitUntil: 'networkidle2', timeout: 20000 });
await page.waitForSelector('.controls', { timeout: 20000 });

const afterFirst = await page.evaluate(() => ({
  url: location.href,
  token: localStorage.getItem('nmrc.bindingToken'),
  hasPair: new URL(location.href).searchParams.has('pair'),
}));
console.log('FIRST=' + JSON.stringify({ ...afterFirst, token: afterFirst.token ? 'present' : null }));
await page.screenshot({ path: join(outDir, 'first.png') });

// 2. 打开带「过期绑定码」的旧链接（模拟用户收藏的二维码地址）
await page.goto(`${origin}/?pair=EXPIRED0000000000`, { waitUntil: 'networkidle2', timeout: 20000 });
let hasControls = true;
try {
  await page.waitForSelector('.controls', { timeout: 12000 });
} catch {
  hasControls = false;
}

const afterSecond = await page.evaluate(() => ({
  url: location.href,
  token: localStorage.getItem('nmrc.bindingToken'),
  hasPair: new URL(location.href).searchParams.has('pair'),
  body: document.body.textContent?.slice(0, 80) ?? '',
}));
console.log('SECOND=' + JSON.stringify({ ...afterSecond, token: afterSecond.token ? 'present' : null }));
await page.screenshot({ path: join(outDir, 'second.png') });

await browser.close();

const pass =
  afterFirst.hasPair === false &&
  afterFirst.token !== null &&
  hasControls === true &&
  afterSecond.hasPair === false &&
  afterSecond.token === afterFirst.token;

console.log(pass ? 'RESULT=PASS' : 'RESULT=FAIL');
process.exit(pass ? 0 : 1);
