/**
 * 握手卡死后的自动恢复检查（真实 Edge + 黑洞代理）。
 *
 * 背景：WebSocket 停在 CONNECTING 时不会触发 close。旧实现里 connect() 见到
 * CONNECTING 就直接返回，看门狗也只会再调 connect()，于是所有重连都被挡住，
 * 界面一直停在「正在连接…」，用户只能刷新页面（或重新扫码）才能恢复。
 *
 * 做法：在中间放一个只接受 TCP、不回任何数据的黑洞代理。
 * 断言：
 * 1. 黑洞期间客户端会主动丢弃卡死的连接并新建（连接数 >= 2）；
 * 2. 代理恢复正常转发后，界面自动回到「已连接」，全程不刷新页面。
 *
 * 用法：node tools/check-connect-timeout.mjs <绑定码> [输出目录]
 */

import puppeteer from 'puppeteer-core';
import net from 'node:net';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const code = process.argv[2];
const outDir = process.argv[3] ?? './tmp-connect-timeout';
if (!code) {
  console.error('用法: node check-connect-timeout.mjs <绑定码> [输出目录]');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

const PORT = 8792;
const TARGET = 8787;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** hold = 接受连接但不回数据（模拟握手卡死）；forward = 正常转发到本机服务端。 */
let mode = 'hold';
let accepted = 0;

const proxy = net.createServer((socket) => {
  accepted++;
  socket.on('error', () => {});

  if (mode === 'hold') return; // 不读不写，连接会一直停在 CONNECTING

  const upstream = net.connect(TARGET, '127.0.0.1');
  upstream.on('error', () => socket.destroy());
  socket.pipe(upstream);
  upstream.pipe(socket);
});

await new Promise((done) => proxy.listen(PORT, '127.0.0.1', done));

const browser = await puppeteer.launch({
  executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
page.on('pageerror', (err) => console.log('PAGE_ERROR ' + err.message));

let failed = false;
const fail = (message) => {
  failed = true;
  console.error('FAIL ' + message);
};

try {
  // 1) 正常绑定，取得可用的绑定凭证
  await page.goto(`http://127.0.0.1:8787/?pair=${encodeURIComponent(code)}`, {
    waitUntil: 'networkidle2',
    timeout: 20000,
  });
  await page.waitForSelector('.statusbar', { timeout: 20000 });
  await page.waitForFunction(
    () => document.querySelector('.statusbar')?.getAttribute('data-state') === 'online',
    { timeout: 20000 },
  );

  // 2) 让客户端连黑洞：握手会一直卡在 CONNECTING
  await page.goto('http://127.0.0.1:8787/?server=ws://127.0.0.1:8792', {
    waitUntil: 'domcontentloaded',
    timeout: 20000,
  });
  await page.waitForSelector('.statusbar', { timeout: 20000 });

  // 握手超时 8 秒 + 看门狗 5 秒，24 秒内应至少重建一次连接
  await sleep(24_000);
  const duringHold = accepted;
  console.log(`ACCEPTED_DURING_HOLD=${duringHold}`);

  if (duringHold < 2) {
    fail(`卡死连接没有被丢弃重建（黑洞只收到 ${duringHold} 次连接）`);
  }

  // 3) 恢复转发：下一次重试应该能连上并回到「已连接」
  mode = 'forward';
  const recovered = await page
    .waitForFunction(
      () => document.querySelector('.statusbar')?.getAttribute('data-state') === 'online',
      { timeout: 25_000 },
    )
    .then(() => true)
    .catch(() => false);

  const text = await page.evaluate(() =>
    (document.querySelector('.statusbar')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
  );
  console.log('STATUS=' + text);
  await page.screenshot({ path: join(outDir, 'recovered.png') });

  if (!recovered) fail('代理恢复后没有自动回到已连接：' + text);
  if (text.includes('离线')) fail('界面显示电脑离线：' + text);
} catch (error) {
  fail('异常：' + error.message);
} finally {
  await browser.close();
  proxy.close();
}

if (failed) process.exit(1);
console.log('PASS 握手卡死会自动重建并在链路恢复后连上');
