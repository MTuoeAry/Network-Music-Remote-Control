/** 相机取消/拒绝与真实二维码图片解码回归；隔离内存库，不碰现有授权。 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { startServer } from '../apps/server/dist/index.js';
import { hashToken } from '../apps/server/dist/security/tokens.js';

const code = 'ABCDEFGHJKLMNPQRST';
assert.equal(code.length, 18);
mkdirSync('.temp/scanner-checks', { recursive: true });
const generator = resolve('tests/desktop/bin/Debug/net10.0-windows10.0.19041.0/win-x64/Nmrc.Desktop.Checks.exe');
const validQr = resolve('.temp/scanner-checks/valid.png');
const foreignQr = resolve('.temp/scanner-checks/foreign.png');
for (const [text, path] of [[code, validQr], [`https://untrusted.invalid/?pair=${code}`, foreignQr]]) {
  const result = spawnSync(generator, ['--qr', text, path], { stdio: 'inherit' });
  assert.equal(result.status, 0);
}
const server = await startServer({ port: 0, host: '127.0.0.1', dbPath: ':memory:', publicBaseUrl: 'http://localhost', registrationToken: null,
  coverCacheSize: 10, webRoot: resolve('apps/web/dist') });
server.store.createDevice('dev_scan', 'Scanner test', 'test-token', Date.now());
server.store.createPairing(hashToken(code), 'dev_scan', 0);
let browser;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function wait(page, predicate) {
  for (let i = 0; i < 80; i++) { if (await page.evaluate(predicate)) return; await sleep(100); }
  throw new Error('Scanner browser check timed out');
}
const click = (page, title) => page.evaluate((label) => {
  const button = [...document.querySelectorAll('button')].find((el) => el.textContent === label);
  if (!button) throw new Error('Button missing: ' + label);
  button.click();
}, title);
try {
  browser = await puppeteer.launch({ executablePath: process.env.NMRC_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: 'new', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.port}`, { waitUntil: 'networkidle2' });
  await page.evaluate(() => {
    window.scanTracksStopped = 0;
    navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => { window.resolveScanCamera = resolve; });
  });
  await click(page, '扫码绑定');
  await wait(page, () => !!document.querySelector('.scanner-video'));
  await click(page, '改用绑定码');
  await page.evaluate(() => window.resolveScanCamera({ getTracks: () => [{ stop: () => window.scanTracksStopped++ }] }));
  await wait(page, () => window.scanTracksStopped === 1);
  console.log('PASS: cancel before camera permission resolves releases acquired tracks');
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('denied', 'NotAllowedError'); }; });
  await click(page, '扫描电脑二维码');
  await wait(page, () => document.querySelector('.scanner-notice')?.textContent.includes('未获得相机权限'));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: '.temp/scanner-checks/permission-denied.png' });
  console.log('PASS: denied camera permission gives image/manual alternatives without layout overflow');
  const file = await page.$('input[type="file"]');
  await file.uploadFile(foreignQr);
  await wait(page, () => document.querySelector('.scanner-notice')?.textContent.includes('未找到有效'));
  assert.equal(server.store.listBindings('dev_scan').length, 0);
  console.log('PASS: foreign QR URL cannot authorize or navigate');
  await file.uploadFile(validQr);
  await wait(page, () => !!document.querySelector('.controls'));
  assert.equal(server.store.listBindings('dev_scan').length, 1);
  assert.equal(await page.evaluate(() => !!localStorage.getItem('nmrc.bindingToken')), true);
  assert.equal(errors.length, 0, errors.join(';'));
  console.log('PASS: actual QR image decoder binds and persists authorization');
} finally { await browser?.close(); await server.close(); }
