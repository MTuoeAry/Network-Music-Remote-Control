/**
 * 官网截图检查：使用系统已安装的 Edge，按桌面与手机视口打开页面并截图。
 *
 * 用法：node tools/shot-site.mjs <基础地址> <输出目录> [路径...]
 *   例：node tools/shot-site.mjs http://127.0.0.1:4321 .temp/site-shots / /download
 *
 * 依赖仓库根目录的 puppeteer-core（与 tools/shot-pwa.mjs 相同）。
 */

import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = (process.argv[2] ?? 'http://127.0.0.1:4321').replace(/\/$/, '');
const outDir = process.argv[3] ?? './site-shots';
const paths = process.argv.slice(4).length > 0 ? process.argv.slice(4) : ['/'];
mkdirSync(outDir, { recursive: true });

const viewports = [
  { name: 'desktop', width: 1440, height: 900, dpr: 1, mobile: false },
  { name: 'laptop', width: 1120, height: 800, dpr: 1, mobile: false },
  { name: 'tablet', width: 820, height: 1180, dpr: 1, mobile: false },
  { name: 'phone', width: 390, height: 844, dpr: 2, mobile: true },
  { name: 'phone-small', width: 320, height: 568, dpr: 2, mobile: true },
];

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const problems = [];

for (const path of paths) {
  const slug = path === '/' ? 'home' : path.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
  for (const vp of viewports) {
    const page = await browser.newPage();
    await page.setViewport({
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: vp.dpr,
      isMobile: vp.mobile,
      hasTouch: vp.mobile,
    });
    await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await new Promise((resolve) => setTimeout(resolve, 400));

    // 截图期间关闭平滑滚动与进场动画，避免整页截图出现未触发状态
    await page.addStyleTag({
      content: 'html{scroll-behavior:auto!important}html.js-ready .reveal{opacity:1!important;transform:none!important;transition:none!important}',
    });
    // 触发滚动进场后再回到顶部，保证整页截图包含可见内容
    await page.evaluate(async () => {
      const step = window.innerHeight * 0.8;
      for (let y = 0; y < document.body.scrollHeight; y += step) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 60));
      }
      window.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 300));
    });

    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      height: document.body.scrollHeight,
    }));
    if (metrics.scrollWidth > metrics.clientWidth + 1) {
      problems.push(`${path} @${vp.name}: 横向溢出 ${metrics.scrollWidth} > ${metrics.clientWidth}`);
    }

    await page.screenshot({ path: join(outDir, `${slug}-${vp.name}.png`), fullPage: true });
    await page.screenshot({ path: join(outDir, `${slug}-${vp.name}-fold.png`), fullPage: false });
    await page.close();
  }
}

await browser.close();

if (problems.length > 0) {
  process.exitCode = 1;
  console.log('发现问题：');
  for (const p of problems) console.log(' - ' + p);
} else {
  console.log('未发现横向溢出。');
}
console.log(`截图已输出到 ${outDir}`);
