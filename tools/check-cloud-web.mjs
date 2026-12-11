/** Actual cloud PWA + actual Windows client. No player commands are issued. */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const [origin, code] = process.argv.slice(2);
const offlineMode = code === '--offline';
if (!origin || !code || ['music.orangestar.asia', 'orange-remote-staging.orangestar.asia'].includes(new URL(origin).hostname))
  throw new Error('需要独立测试域名和公开配对会话码');
const output = resolve('.temp/cloud-browser');
await mkdir(output, { recursive: true });
const browser = await puppeteer.launch({
  executablePath:
    process.env.NMRC_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  headless: true,
  userDataDir: resolve(output, 'profile'),
  args: ['--no-sandbox'],
});
let checks = 0;
const pass = (message) => {
  checks++;
  console.log('PASS: ' + message);
};
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (offlineMode) {
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.body.innerText.includes('电脑离线'), {
      timeout: 30000,
    });
    assert.equal(await page.evaluate(() => localStorage.getItem('nmrc.bindingToken')), '@cookie');
    assert.equal(await page.evaluate(() => fetch('/api/session').then((r) => r.status)), 200);
    assert.equal(await page.$('.cover-wrap img'), null);
    await page.screenshot({ path: resolve(output, 'desktop-offline.png'), fullPage: true });
    pass('cloud PWA and existing authorization remain available with the real desktop stopped');
    assert.deepEqual(errors, []);
  } else {
    await page.goto(origin + '/?pair=' + encodeURIComponent(code), {
      waitUntil: 'domcontentloaded',
    });
    await page.waitForFunction(
      () =>
        localStorage.getItem('nmrc.bindingToken') === '@cookie' ||
        document.body.innerText.includes('核对码'),
      { timeout: 30000 },
    );
    if (await page.evaluate(() => localStorage.getItem('nmrc.bindingToken') !== '@cookie')) {
      console.log('WAIT: ' + (await page.$eval('[role="status"]', (node) => node.textContent)));
      await page.screenshot({ path: resolve(output, 'pending.png'), fullPage: true });
    }
    await page.waitForFunction(() => localStorage.getItem('nmrc.bindingToken') === '@cookie', {
      timeout: 240000,
    });
    await page.waitForSelector('.cover-wrap img', { timeout: 20000 });
    await page.waitForFunction(() => document.querySelector('.cover-wrap img')?.naturalWidth > 0, {
      timeout: 20000,
    });
    assert.equal(new URL(page.url()).search, '');
    assert.equal(new URL(page.url()).hash, '');
    pass('desktop approval completes pairing; the control URL has no credential');
    const session = await page.evaluate(() => fetch('/api/session').then((r) => r.json()));
    assert.ok(session.bindingId && session.deviceName);
    const initial = await page.evaluate(() => ({
      scriptCookie: document.cookie,
      token: localStorage.getItem('nmrc.bindingToken'),
      width: document.querySelector('.cover-wrap img').naturalWidth,
      overflow: document.documentElement.scrollWidth > innerWidth,
    }));
    assert.ok(!initial.scriptCookie.includes('__Host-orange_session'));
    assert.equal(initial.token, '@cookie');
    assert.equal(initial.overflow, false);
    pass('real desktop artwork loads; no script-readable cloud credential or horizontal overflow');
    await page.screenshot({ path: resolve(output, 'connected.png'), fullPage: true });
    await page.evaluate(() => localStorage.clear());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => localStorage.getItem('nmrc.bindingToken') === '@cookie', {
      timeout: 20000,
    });
    const restored = await page.evaluate(() => fetch('/api/session').then((r) => r.json()));
    assert.equal(restored.bindingId, session.bindingId);
    pass('empty localStorage restores the same binding from HttpOnly cookie');
    const second = await browser.newPage();
    await second.goto(origin, { waitUntil: 'domcontentloaded' });
    await second.waitForFunction(() => localStorage.getItem('nmrc.bindingToken') === '@cookie', {
      timeout: 20000,
    });
    assert.equal(
      (await second.evaluate(() => fetch('/api/session').then((r) => r.json()))).bindingId,
      session.bindingId,
    );
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.cover-wrap img', { timeout: 20000 });
    assert.equal(
      (await page.evaluate(() => fetch('/api/session').then((r) => r.json()))).bindingId,
      session.bindingId,
    );
    pass('multiple windows and reload do not create or revoke a binding');
    const manifest = await (await fetch(origin + '/manifest.webmanifest')).json();
    assert.equal(manifest.start_url, '/');
    assert.ok(!JSON.stringify(manifest).includes('access='));
    const cover = await page.$eval('.cover-wrap img', (node) => node.src);
    assert.equal((await fetch(cover)).status, 401);
    pass('manifest has a stable non-secret launch URL; unauthenticated cover requests are denied');
    await page.goto(origin + '/?server=https://invalid.example', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.cover-wrap img', { timeout: 20000 });
    assert.equal(
      (await page.evaluate(() => fetch('/api/session').then((r) => r.json()))).bindingId,
      session.bindingId,
    );
    pass('cloud build cannot redirect session credentials with a server query parameter');
    const timings = await page.evaluate(async () => {
      const socket = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws', 'nmrc.v1');
      const elapsed = [];
      let command = null,
        offset = 0;
      return await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          socket.close();
          reject(new Error('Native command round trip timed out'));
        }, 30000);
        function next() {
          const id = crypto.randomUUID();
          command = { id, started: performance.now() };
          socket.send(
            JSON.stringify({
              type: 'mobile.command',
              command: { commandId: id, name: 'cancelSleepTimer', issuedAt: Date.now() + offset },
            }),
          );
        }
        socket.onopen = () =>
          socket.send(
            JSON.stringify({ type: 'mobile.hello', protocolVersion: 1, bindingToken: '@cookie' }),
          );
        socket.onerror = () => {
          clearTimeout(timeout);
          reject(new Error('Native command socket failed'));
        };
        socket.onmessage = (event) => {
          const message = JSON.parse(event.data);
          if (message.type === 'hello.ack') {
            offset = message.serverTime - Date.now();
            next();
          }
          if (message.type === 'command.result' && message.result.commandId === command?.id) {
            if (!message.result.ok) {
              clearTimeout(timeout);
              socket.close();
              reject(new Error('Native command rejected'));
              return;
            }
            elapsed.push(Math.round(performance.now() - command.started));
            if (elapsed.length === 5) {
              clearTimeout(timeout);
              socket.close();
              resolve(elapsed);
            } else next();
          }
        };
      });
    });
    pass('five real Windows cancel-empty-timer commands acknowledged without changing playback');
    console.log('Native command receipt RTT ms: ' + JSON.stringify(timings));
    assert.deepEqual(errors, []);
    console.log(
      `RESULT: ${checks} cloud browser checks passed. Chromium only; iPhone standalone still requires real-device verification.`,
    );
  }
} finally {
  await browser.close();
}
