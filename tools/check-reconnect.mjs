/**
 * 断线自动重连回归检查（真实 Edge + 可控代理）。
 *
 * 背景：用户反馈开飞行模式再联网后页面停在「正在重连…」，刷新才恢复。
 * 浏览器 DevTools 的 offline 模拟不会中断已建立的 WebSocket，用它测会得到假结果，
 * 因此这里在中间放一个 TCP 代理，杀掉代理制造真实断开，再恢复代理验证自动重连。
 *
 * 断言：
 * 1. 代理被杀后，界面进入「正在重连…」；
 * 2. 代理恢复 + 触发 online 事件后，5 秒内自动回到「已连接」，全程不刷新。
 *
 * 用法：node tools/check-reconnect.mjs <pairingCode> <输出目录>
 */

import puppeteer from 'puppeteer-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const code = process.argv[2];
const outDir = process.argv[3] ?? './tmp-reconnect-shots';
if (!code) {
  console.error('用法: node check-reconnect.mjs <绑定码> [输出目录]');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

const here = dirname(fileURLToPath(import.meta.url));
const proxyScript = join(here, 'ws-latency-proxy.mjs');
const PROXY_PORT = 8799;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startProxy() {
  return spawn(process.execPath, [proxyScript, String(PROXY_PORT), '8787', '0', '0'], {
    stdio: 'ignore',
  });
}

let proxy = startProxy();
await sleep(600);

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
page.on('pageerror', (err) => console.log('PAGE_ERROR ' + err.message));

// 页面从 8787 提供，但 WebSocket 走代理，便于人为制造断开
const url = `http://127.0.0.1:8787/?pair=${encodeURIComponent(code)}&server=http://127.0.0.1:${PROXY_PORT}`;
await page.goto(url, { waitUntil: 'networkidle2', timeout: 20000 });
await page.waitForSelector('.controls', { timeout: 20000 });

const readState = () =>
  page.evaluate(() => ({
    link: document.querySelector('.statusbar')?.getAttribute('data-state') ?? null,
    text: document.querySelector('.statusbar')?.textContent ?? '',
  }));

console.log('ONLINE=' + JSON.stringify(await readState()));

// 杀掉代理 → 连接真实断开
proxy.kill();
let dropped = false;
for (let i = 0; i < 40; i++) {
  await sleep(250);
  const state = await readState();
  if (state.link === 'reconnecting' || state.link === 'offline') {
    dropped = true;
    console.log('DROPPED=' + JSON.stringify(state));
    break;
  }
}
await page.screenshot({ path: join(outDir, 'dropped.png') });

// 恢复代理，并模拟系统网络恢复事件
proxy = startProxy();
await sleep(300);
const t0 = Date.now();
await page.evaluate(() => window.dispatchEvent(new Event('online')));

let recovered = false;
let elapsed = 0;
for (let i = 0; i < 40; i++) {
  await sleep(250);
  const state = await readState();
  if (state.link === 'online') {
    recovered = true;
    elapsed = Date.now() - t0;
    break;
  }
}
console.log(`RECOVERED=${recovered} elapsed=${elapsed}ms`);
await page.screenshot({ path: join(outDir, 'recovered.png') });

await browser.close();
proxy.kill();

const pass = dropped === true && recovered === true && elapsed < 5000;
console.log(pass ? 'RESULT=PASS' : 'RESULT=FAIL');
process.exit(pass ? 0 : 1);
