/** 浏览器授权恢复回归：独立测试库，不操作真实播放器或现有授权。 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { WebSocket } from 'ws';
import { startServer } from '../apps/server/dist/index.js';
import { hashToken } from '../apps/server/dist/security/tokens.js';

const server = await startServer({
  host: '127.0.0.1', port: 0, dbPath: ':memory:', publicBaseUrl: 'http://127.0.0.1',
  registrationToken: null, coverCacheSize: 10, webRoot: resolve('apps/web/dist'),
});
const origin = `http://127.0.0.1:${server.port}`;
const token = 'regression-home-screen-binding-token';
const now = Date.now();
server.store.createDevice('dev_recovery', '恢复测试电脑', 'device-test-token', now);
server.store.createBinding('bnd_recovery', 'dev_recovery', token, '测试手机', now);
let browser;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const launchBrowser = () => puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: 'new', args: ['--no-sandbox'],
});
async function waitFor(page, predicate) {
  for (let i = 0; i < 60; i++) {
    if (await page.evaluate(predicate)) return;
    await sleep(100);
  }
  throw new Error('浏览器状态等待超时');
}
try {
  browser = await launchBrowser();
  const first = await browser.newPage();
  await first.goto(origin);
  await first.evaluate((value) => {
    localStorage.setItem('nmrc.bindingToken', value);
    localStorage.setItem('nmrc.deviceName', '恢复测试电脑');
  }, token);
  await first.goto(origin);
  await waitFor(first, () => !!document.querySelector('.controls'));
  const second = await browser.newPage();
  await second.goto(origin);
  await waitFor(second, () => !!document.querySelector('.controls'));
  await sleep(300);
  const remembered = await second.evaluate(() => localStorage.getItem('nmrc.bindingToken'));
  assert.equal(remembered, token, '再次打开时，旧页面不得清除新页面共用的授权');
  console.log('PASS: 两个窗口同时打开仍保留授权');
  assert.equal(await first.evaluate(() => document.body.textContent.includes('授权已失效')), false);

  await second.evaluate(() => localStorage.clear());
  await second.goto(origin);
  await waitFor(second, () => !!document.querySelector('.controls'));
  assert.equal(await second.evaluate(() => localStorage.getItem('nmrc.bindingToken')), token);
  console.log('PASS: localStorage 清空后由 Cookie 恢复');

  // 由浏览器实际取得安装信息，再在全新浏览器容器中使用其 start_url。
  await sleep(300);
  const manifest = await second.evaluate(async () => {
    const response = await fetch(document.querySelector('link[rel="manifest"]').href, { cache: 'no-store' });
    return { ...(await response.json()), cache: response.headers.get('cache-control') };
  });
  assert.equal(manifest.start_url, `/#access=${token}`);
  assert.equal(manifest.cache, 'private, no-store');
  assert.equal(manifest.id, '/');
  const personalEntry = origin + manifest.start_url;
  await browser.close();
  browser = await launchBrowser();
  let fresh = await browser.newPage();
  await fresh.goto(personalEntry);
  await waitFor(fresh, () => document.querySelector('.statusbar')?.textContent.includes('电脑离线'));
  assert.equal(await fresh.evaluate(() => localStorage.getItem('nmrc.bindingToken')), token);
  console.log('PASS: 无 Cookie / 无本地存储的新容器从主屏幕入口恢复原授权');

  // 部分手机独立窗口启动时只打开根路径。关闭前一个窗口后不能靠存活的连接恢复。
  await fresh.close();
  fresh = await browser.newPage();
  await fresh.goto(origin);
  await waitFor(fresh, () => document.querySelector('.statusbar')?.textContent.includes('电脑离线'));
  assert.equal(await fresh.evaluate(() => localStorage.getItem('nmrc.bindingToken')), token);
  assert.equal(await fresh.evaluate(() => location.hash.includes('access=')), true);
  assert.equal(server.store.listBindings('dev_recovery').length, 1);
  console.log('PASS: 独立入口关闭后重新打开根路径，服务端确认原绑定且没有新增授权');

  const another = await browser.newPage();
  await another.goto(personalEntry);
  await waitFor(another, () => !!document.querySelector('.controls'));
  await sleep(300);
  assert.equal(await another.evaluate(() => document.body.textContent.includes('重复握手')), false);

  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`, 'nmrc.v1');
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('解绑超时')), 5000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'mobile.hello', protocolVersion: 1, bindingToken: token })));
    ws.on('error', reject);
    ws.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.type === 'hello.ack') ws.send(JSON.stringify({ type: 'mobile.unbind' }));
      if (message.type === 'revoked') { clearTimeout(timeout); resolve(); }
    });
  });
  ws.close();
  for (const page of [fresh, another]) {
    await waitFor(page, () => document.body.textContent.includes('授权已失效'));
    assert.equal(await page.evaluate(() => localStorage.getItem('nmrc.bindingToken')), null);
    assert.equal(await page.evaluate(() => location.hash.includes('access=')), false);
  }
  await fresh.goto(personalEntry);
  await waitFor(fresh, () => document.body.textContent.includes('授权已失效'));
  assert.equal(await fresh.evaluate(() => localStorage.getItem('nmrc.bindingToken')), null);
  assert.equal(server.store.listBindings('dev_recovery').length, 0);
  console.log('PASS: 撤销覆盖全部窗口，旧主屏幕入口无法恢复已撤销授权');

  await another.close();
  server.store.createPairing(hashToken('BROWSERFIRSTBIND123'), 'dev_recovery', 0);
  await fresh.goto(`${origin}/?pair=BROWSERFIRSTBIND123`);
  await waitFor(fresh, () => !!document.querySelector('.controls'));
  await sleep(300);
  assert.equal(await fresh.evaluate(() => document.body.textContent.includes('重复握手')), false);
  assert.equal(await fresh.evaluate(() => new URL(location.href).searchParams.has('pair')), false);
  assert.equal(await fresh.evaluate(() => location.hash.includes('access=')), true);
  assert.equal(server.store.listBindings('dev_recovery').length, 1);
  console.log('PASS: 首次扫码不重复握手，自动保存个人入口');

  await fresh.click('.device-control');
  await fresh.click('.connection-sheet .link-btn');
  assert.equal(server.store.listBindings('dev_recovery').length, 1);
  await fresh.click('.unbind-confirm .danger');
  await waitFor(fresh, () => !!document.querySelector('.onboarding-screen'));
  assert.equal(await fresh.evaluate(() => localStorage.getItem('nmrc.bindingToken')), null);
  assert.equal(await fresh.evaluate(() => location.hash.includes('access=')), false);
  assert.equal(server.store.listBindings('dev_recovery').length, 0);
  console.log('PASS: 设备详情二次确认后清除手机和中继的绑定，回到扫码页');
} finally {
  await browser?.close();
  await server.close();
}
