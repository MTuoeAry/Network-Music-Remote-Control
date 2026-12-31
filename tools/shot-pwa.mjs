/**
 * 移动端 PWA 真实视口截图验证。
 * 使用系统已安装的 Edge，以手机尺寸视口打开页面并截图。
 *
 * 用法：node tools/shot-pwa.mjs <url> <输出目录> [绑定码]
 *
 * 绑定码为一次性凭证：首次绑定后凭证已写入 localStorage，
 * 后续视口复用同一浏览器上下文即可，无需重复绑定。
 */

import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const url = process.argv[2] ?? 'http://127.0.0.1:8787/';
const outDir = process.argv[3] ?? './pwa-shots';
mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const viewports = [
  { name: 'iphone-dark', width: 390, height: 844, dpr: 2, scheme: 'dark' },
  { name: 'iphone-light', width: 390, height: 844, dpr: 2, scheme: 'light' },
  { name: 'android-small', width: 360, height: 640, dpr: 2, scheme: 'dark' },
];

// 复用同一页面以保留 localStorage 中的绑定凭证
const page = await browser.newPage();
await page.setViewport({
  width: viewports[0].width,
  height: viewports[0].height,
  deviceScaleFactor: viewports[0].dpr,
  isMobile: true,
  hasTouch: true,
});
await page.goto(url, { waitUntil: 'networkidle2', timeout: 15000 });
await new Promise((r) => setTimeout(r, 3000));

for (const vp of viewports) {
  await page.setViewport({
    width: vp.width,
    height: vp.height,
    deviceScaleFactor: vp.dpr,
    isMobile: true,
    hasTouch: true,
  });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: vp.scheme }]);
  await new Promise((r) => setTimeout(r, 1200));

  const path = join(outDir, `${vp.name}.png`);
  await page.screenshot({ path, fullPage: true });
  console.log(`SAVED=${path}`);

  const info = await page.evaluate(() => {
    const q = (sel) => document.querySelector(sel);
    return {
      title: q('.track .title')?.textContent ?? null,
      artist: q('.track .artist')?.textContent ?? null,
      player: q('.player-source .player')?.textContent ?? null,
      status: q('.statusbar')?.textContent ?? null,
      hasCover: Boolean(q('.cover-wrap img')),
      // 封面必须来自服务端基址（?server= 覆盖时不能仍指向当前页面源）
      coverSrc: q('.cover-wrap img')?.getAttribute('src') ?? null,
      buttons: [...document.querySelectorAll('.controls .ctrl')].map((b) =>
        b.getAttribute('aria-label'),
      ),
      hasVolume: Boolean(q('.volume input[type=range]')),
      volumeNote: q('.volume-note')?.textContent ?? null,
      // 能力降级检查：不应存在进度条
      hasProgress: document.querySelectorAll('input[type=range]').length > 1,
      docHeight: document.documentElement.scrollHeight,
      viewportHeight: window.innerHeight,
    };
  });
  console.log('INFO=' + JSON.stringify(info));
}

await browser.close();
console.log('DONE');
