/** 真 Edge + 临时本地中继和可控桌面回执，避免切换用户正在听的歌。 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { WebSocket } from 'ws';
import { idleState } from '@nmrc/protocol';
import { startServer } from '../apps/server/dist/index.js';

const server = await startServer({
  port: 0, host: '127.0.0.1', dbPath: ':memory:', publicBaseUrl: 'http://localhost',
  registrationToken: null, coverCacheSize: 10,
  webRoot: resolve(process.argv.slice(2).find(arg => arg !== '--service') ?? 'apps/web/dist'),
});
const base = `http://127.0.0.1:${server.port}`;
const bindingToken = 'queue-render-browser-test-token';
const deviceToken = 'queue-render-desktop-test-token';
server.store.createDevice('dev_queue', '我的电脑', deviceToken, Date.now());
server.store.createBinding('bnd_queue', 'dev_queue', bindingToken, '测试浏览器', Date.now());
const items = Array.from({ length: 417 }, (_, index) => ({
  id: String(1000 + index), title: '曲目 ' + (index + 1), artist: '演奏者', album: '专辑', duration: 151 + index,
}));
items[45].title = '曲目测试 <img src=x onerror=alert(1)>'.repeat(5);
const commands = [];
const previews = [];
let desktop;
let browser;
let seq = 0;

const summary = (index) => ({ token: '1'.repeat(32), currentId: items[index].id,
  total: items.length, currentIndex: index, canPlay: true });
const track = index => ({ title: items[index].title, artist: items[index].artist, album: items[index].album, coverId: null });
let state = {
  ...idleState(seq, Date.now()), status: 'playing', volume: 24, position: 31, duration: 192,
  track: track(41), player: { id: 'cloudmusic', name: '网易云音乐' }, queue: summary(41),
  capabilities: { playPause: true, previous: true, next: true, seek: false, playMode: true,
    repeatMode: true, shuffle: true, exclusivePlayMode: true,
    playerVolume: true, cover: false, metadata: true, album: false },
  repeatMode: 'all', shuffleEnabled: false, playerVolume: 68, playerMuted: false,
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function waitFor(page, predicate, ...args) {
  for (let i = 0; i < 70; i++) {
    if (await page.evaluate(predicate, ...args)) return;
    await sleep(100);
  }
  throw new Error('Queue browser check timed out');
}
async function waitForCommand(count) {
  for (let i = 0; i < 50 && commands.length < count; i++) await sleep(50);
  assert.equal(commands.length, count, 'expected relayed command must arrive at isolated desktop');
}
async function connectDesktop() {
  const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`, 'nmrc.v1');
  await new Promise((done, reject) => {
    const timer = setTimeout(() => reject(new Error('Desktop hello timeout')), 5000);
    socket.on('open', () => socket.send(JSON.stringify({
      type: 'desktop.hello', protocolVersion: 1, deviceId: 'dev_queue', deviceToken,
      deviceName: '隔离测试电脑', clientVersion: '0.1.0',
    })));
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.type === 'hello.ack') { clearTimeout(timer); done(); }
      if (message.type === 'error') console.error(message.message);
      if (message.type === 'ping') socket.send(JSON.stringify({ type: 'pong', ts: message.ts }));
      if (message.type === 'queue.preview') previews.push(message);
      if (message.type === 'command.relay') commands.push(message.command);
    });
    socket.on('error', reject);
  });
  return socket;
}
function report(patch = {}) {
  state = { ...state, ...patch, seq: ++seq, updatedAt: Date.now() };
  desktop.send(JSON.stringify({ type: 'desktop.state', state }));
}

function respond(command, patch) {
  desktop.send(JSON.stringify({ type: 'desktop.command.result',
    result: { commandId: command.commandId, ok: true, error: null, executedAt: Date.now(), ...patch } }));
}
async function replyPage(n, offset) {
  await waitForCommand(n);
  const cmd = commands[n - 1];
  assert.equal(cmd.name, 'getQueue');
  assert.equal(cmd.queueToken, state.queue.token);
  assert.equal(cmd.queueOffset, offset);
  respond(cmd, { queue: { token: cmd.queueToken, offset, total: items.length, items: items.slice(offset, offset + 30) } });
}
try {
  desktop = await connectDesktop();
  report();
  browser = await puppeteer.launch({
    executablePath: process.env.NMRC_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    headless: true,
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1');
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${base}/#access=${bindingToken}`, { waitUntil: 'networkidle2' });

  const row = index => '.queue-row[data-id="' + items[index].id + '"]';
  const selected = () => page.$eval('.queue-row[aria-current="true"]', el => el.dataset.id);
  const shot = name => page.screenshot({ path: '.temp/queue-ui/' + name + '.png' });
  const show = selector => page.waitForSelector(selector, { visible: true, timeout: 5000 });
  mkdirSync('.temp/queue-ui', { recursive: true });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await show('.queue-open');
  assert.equal(commands.length, 0);
  await page.tap('.queue-open');
  await replyPage(1, 30);
  await show(row(41));
  await sleep(400);
  assert.equal(await selected(), items[41].id);
  assert.equal(await page.$$eval('.queue-row img', x => x.length), 0);
  assert(await page.$eval('.queue-scroll', el => el.scrollWidth <= el.clientWidth));
  assert(await page.$eval(row(41), el => Math.abs(el.getBoundingClientRect().top - 534) < 85));
  assert(await page.$eval('.queue-insert', el => el.hidden));
  await shot('queue-dark');
  await page.tap(row(42));
  await waitForCommand(2);
  const play = commands[1];
  assert.equal(play.name, 'playQueueItem');
  assert.equal(play.queueItemId, items[42].id);
  await page.tap(row(43));
  await show('.is-waiting');
  assert.equal(await page.$eval('.queue-count', el => el.textContent), '正在切歌…');
  assert.equal(await selected(), items[41].id);
  report({ queue: summary(42), track: track(42), status: 'playing' });
  await waitFor(page, () => document.querySelector('.queue-count').textContent === '正在核对进度…');
  assert(await page.$('.is-waiting'));
  report({ queue: summary(41), track: track(41), status: 'playing' });
  await waitFor(page, () => document.querySelector('.queue-count').textContent === '正在切歌…');
  respond(play, {});
  await sleep(100);
  assert.equal(await selected(), items[41].id);
  assert.equal(commands.length, 2);
  await shot('pending');
  report({ queue: null, status: 'idle', track: null });
  await waitFor(page, () => document.querySelector('.queue-sheet').open &&
    document.querySelector('.queue-row.is-waiting') && !document.querySelector('.queue-row[aria-current="true"]'));
  assert.equal(commands.length, 2);
  report({ queue: summary(42), track: track(42), status: 'playing' });
  await show(row(42) + '[aria-current="true"]:not(.is-waiting)');
  console.log('PASS: initial page, escaped labels, no optimistic selection, double tap blocked');
  await page.evaluate(() => document.querySelector('.queue-scroll').scrollTop = 0);
  await replyPage(3, 0);
  await show(row(0));
  assert(await page.$eval('.queue-scroll', el => el.scrollTop > 1600));
  // 模拟收放手机地址栏，仍停留在正在浏览的歌曲附近。
  const browseTop = 700;
  await page.$eval('.queue-scroll', (el, top) => { el.scrollTop = top; }, browseTop);
  await page.setViewport({ width: 390, height: 748, isMobile: true, hasTouch: true });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.$eval('.queue-scroll', el => el.scrollTop), browseTop);
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  assert.equal(commands.length, 3);
  console.log('PASS: browser viewport changes preserve the queue scroll position');
  for (const offset of [60, 90, 120]) {
    await page.$eval('.queue-scroll', el => el.scrollTop = el.scrollHeight);
    await replyPage(offset / 30 + 2, offset);
    await show(row(offset));
    assert(await page.$$eval('.queue-row', x => x.length <= 90));
  }
  await page.tap('[aria-label="定位当前歌曲"]');
  await replyPage(7, 30);
  await show(row(42));
  await page.evaluate(() => { window.oldItem = document.querySelector('.queue-row'); });
  report({ queue: { ...state.queue, canPlay: false } });
  await show('.queue-notice');
  assert.match(await page.$eval('.queue-notice', el => el.textContent), /仅可查看/);
  await page.tap(row(43));
  assert.equal(commands.length, 7);
  await page.setViewport({ width: 320, height: 568, isMobile: true, hasTouch: true });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await waitFor(page, () => {
    const bounds = document.querySelector('.queue-row[aria-current="true"]')?.getBoundingClientRect();
    return bounds && bounds.bottom < innerHeight && bounds.top > document.querySelector('.queue-head').getBoundingClientRect().bottom;
  });
  await shot('queue-light');
  assert(await page.$eval('.queue-sheet', el => el.scrollWidth <= el.clientWidth));
  console.log('PASS: bidirectional paging, windowed rows, locate, read-only, small and light layouts');
  report({ queue: { ...summary(42), token: '2'.repeat(32) } });
  await waitForCommand(8);
  assert.equal(await page.$$eval('.queue-row', list => list.length), 0);
  respond(commands[7], { ok: false, error: '暂时不可用' });
  await show('.queue-notice button');
  await page.tap('.queue-notice button');
  await replyPage(9, 30);
  await show(row(42));
  await page.evaluate(() => window.oldItem.click());
  await page.keyboard.press('Escape');
  await waitFor(page, () => !document.querySelector('.queue-sheet').open);
  await page.tap('.queue-open');
  await show(row(42));
  assert.equal(commands.length, 9);
  await sleep(320);
  const withInsert = (index, version = 2) => ({
    ...summary(index), token: String(version).repeat(32), canInsert: true,
  });
  const isArmed = () => page.$eval('.queue-insert-help', el => !el.hidden);
  report({ queue: withInsert(42) });
  await show('.queue-insert');
  assert.equal(await isArmed(), false);
  await page.tap('.queue-insert');
  await show('.queue-insert-help');
  assert.match(await page.$eval('.queue-insert-help', el => el.textContent), /唤起电脑上的网易云.*当前曲后.*随机顺序/);
  assert(await page.$eval('.queue-sheet', el => el.scrollWidth <= el.clientWidth));
  await shot('queue-insert-light');
  await page.tap('.queue-insert');
  assert.equal(await isArmed(), false);
  for (const event of ['pagehide', 'visibilitychange']) {
    await page.tap('.queue-insert');
    assert(await isArmed());
    await page.evaluate(type => {
      if (type === 'pagehide') window.dispatchEvent(new Event(type));
      else {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event(type));
        delete document.hidden;
        document.dispatchEvent(new Event(type));
      }
    }, event);
    assert.equal(await isArmed(), false, event + ' must cancel insert mode');
    assert.equal(await page.$eval('.queue-insert', el => el.getAttribute('aria-expanded')), 'false');
    assert.equal(commands.length, 9);
  }
  // 再用两个真实标签页触发浏览器的可见性切换，确保回到原页面不会继续插播。
  await page.$eval('.queue-scroll', el => { el.scrollTop = 600; });
  await page.tap('.queue-insert');
  assert(await isArmed());
  const otherTab = await browser.newPage();
  try {
    await waitFor(page, () => document.hidden);
    assert.equal(await isArmed(), false);
  } finally { await otherTab.close(); }
  await waitFor(page, () => !document.hidden);
  assert.equal(await isArmed(), false);
  assert.equal(await page.$eval('.queue-scroll', el => el.scrollTop), 600);
  assert.equal(commands.length, 9);
  console.log('PASS: pagehide and tab switching disarm insert without losing the scroll position or sending a command');
  await page.tap('.queue-insert');
  await page.tap('[aria-label="关闭播放队列"]');
  await page.tap('.queue-open');
  await show('.queue-insert');
  assert.equal(await isArmed(), false);
  await sleep(320);
  await page.tap('.queue-insert');
  report({ queue: { ...withInsert(42), canInsert: false } });
  await waitFor(page, () => document.querySelector('.queue-insert').hidden);
  assert.equal(await isArmed(), false);
  report({ queue: withInsert(42) });
  await show('.queue-insert');
  await page.tap('.queue-insert');
  report({ queue: withInsert(43), track: track(43) });
  await show(row(43) + '[aria-current="true"]');
  assert.equal(await isArmed(), false);
  await page.tap('.queue-insert');
  report({ queue: withInsert(42, 3), track: track(42) });
  await replyPage(10, 30);
  await show(row(42));
  assert.equal(await isArmed(), false);
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await page.tap('.queue-insert');
  await show('.queue-insert-help');
  await page.tap(row(42));
  assert(await isArmed());
  await page.$eval(row(44), el => { window.previousRow = el; el.scrollIntoView({ block: 'center' }); });
  await shot('queue-insert-dark');
  await page.tap(row(44));
  await waitForCommand(11);
  const insertion = commands[10];
  assert.equal(insertion.name, 'insertQueueItem');
  assert.equal(insertion.queueToken, state.queue.token);
  assert.equal(insertion.queueItemId, items[44].id);
  assert.equal(await isArmed(), false);
  assert.equal(await selected(), items[42].id);
  await page.tap(row(43));
  assert.equal(await page.$eval('.queue-count', el => el.textContent), '正在插播…');
  report({ queue: null, status: 'idle', track: null });
  await waitFor(page, () => document.querySelector('.queue-sheet').open &&
    document.querySelector('.is-waiting') && !document.querySelector('.queue-row[aria-current="true"]'));
  // 桌面已将目标移至当前曲后。先收新版队列，随后才确认播放。
  items.splice(43, 0, items.splice(44, 1)[0]);
  report({ queue: withInsert(42, 4), status: 'playing', track: track(42) });
  await replyPage(12, 30);
  await show(row(43) + '.is-waiting');
  assert.equal(await selected(), items[42].id);
  report({ queue: null, status: 'idle', track: null });
  await waitFor(page, () => document.querySelector('.queue-sheet').open &&
    document.querySelector('.is-waiting') && !document.querySelector('.queue-row[aria-current="true"]'));
  report({ queue: withInsert(43, 4), status: 'playing', track: track(43) });
  await show(row(43) + '[aria-current="true"].is-waiting');
  respond(insertion, {});
  await show(row(43) + '[aria-current="true"]:not(.is-waiting)');
  await page.evaluate(() => window.previousRow.click());
  await page.tap(row(44));
  await waitForCommand(13);
  assert.equal(commands[12].name, 'playQueueItem');
  assert.equal(commands[12].queueToken, state.queue.token);
  assert.equal(commands[12].queueItemId, items[44].id);
  respond(commands[12], {});
  report({ queue: withInsert(44, 4), track: track(44) });
  await show(row(44) + '[aria-current="true"]:not(.is-waiting)');
  await page.tap('.queue-insert');
  await show('.queue-insert-help');
  await page.tap(row(43));
  await waitForCommand(14);
  assert.equal(commands[13].name, 'insertQueueItem');
  respond(commands[13], { ok: false, error: '插播失败' });
  await show('.queue-notice');
  assert.equal(await selected(), items[44].id);
  assert.equal(await isArmed(), false);
  assert.match(await page.$eval('.queue-notice', el => el.textContent), /插播失败/);
  await page.tap('.queue-insert');
  await show('.queue-insert-help');
  assert.equal(commands.length, 14);
  console.log('PASS: optional insert, single-use, cancel, queue refresh, stale rows, real-state confirmation and failure');
  // 从第 2 页一直翻到不足一页的末尾，验证虚拟列表回收后仍按真实 ID 点歌。
  await page.tap('.queue-insert');
  let requests = commands.length;
  for (let offset = 60; offset < items.length; offset += 30) {
    await page.$eval('.queue-scroll', el => el.scrollTop = el.scrollHeight);
    await replyPage(++requests, offset);
    await show(row(offset));
    assert(await page.$$eval('.queue-row', x => x.length <= 90));
  }
  const last = items.length - 1;
  await page.$eval(row(last), el => el.scrollIntoView({ block: 'center' }));
  await page.tap(row(last));
  await waitForCommand(++requests);
  const tail = commands.at(-1);
  assert.equal(tail.name, 'playQueueItem');
  assert.equal(tail.queueItemId, items[last].id);
  assert.equal(tail.queueToken, state.queue.token);
  respond(tail, {});
  report({ queue: withInsert(last, 4), track: track(last) });
  await show(row(last) + '[aria-current="true"]:not(.is-waiting)');
  for (let offset = 300; offset >= 0; offset -= 30) {
    await page.$eval('.queue-scroll', el => el.scrollTop = 0);
    await replyPage(++requests, offset);
    await show(row(offset));
    assert(await page.$$eval('.queue-row', x => x.length <= 90));
  }
  await page.tap('[aria-label="定位当前歌曲"]');
  await replyPage(++requests, 390);
  await show(row(last) + '[aria-current="true"]');
  console.log('PASS: 417 songs, end-to-end paging, last item selection, reverse paging and relocation');
  assert.deepEqual(previews, [], 'old desktops never receive preview traffic');
  const capable = index => ({ ...summary(index), token: state.queue.token, canPreview: true });
  report({ queue: capable(last) });
  await waitFor(page, () => document.querySelector('.queue-insert').hidden);
  await page.keyboard.press('Escape');
  await waitFor(page, () => !document.querySelector('.queue-sheet').open);
  await page.tap('.queue-open');
  await show(row(last));
  await sleep(350);
  assert.equal(previews[0]?.index, last);
  assert.equal(previews[0]?.queueToken, state.queue.token);
  const start = previews.length;
  for (const i of [400, 409, 397, 405]) {
    await page.$eval(row(i), el => el.scrollIntoView({ block: 'center' }));
  }
  await sleep(400);
  assert.equal(previews.length, start + 1);
  assert.equal(previews.at(-1).index, 405);
  assert.equal(commands.length, requests);
  assert.equal(await selected(), items[last].id);
  // 预定位不限制真实选择。点旁边的歌，只有一条明确的普通点歌，不重排。
  await page.tap(row(406));
  await waitForCommand(++requests);
  const picked = commands.at(-1);
  assert.equal(picked.name, 'playQueueItem');
  assert.equal(picked.queueItemId, items[406].id);
  assert.equal(await selected(), items[last].id);
  await show(row(406) + '.is-waiting');
  respond(picked, {});
  report({ queue: capable(406), track: track(406) });
  await show(row(406) + '[aria-current="true"]:not(.is-waiting)');
  await sleep(260);
  assert.equal(previews.at(-1).index, null);
  await page.$eval(row(397), el => el.scrollIntoView({ block: 'center' }));
  await sleep(340);
  assert.equal(previews.at(-1).index, 397);
  await page.$eval(row(405), el => el.scrollIntoView({ block: 'center' }));
  await page.keyboard.press('Escape');
  await sleep(360);
  assert.equal(previews.at(-1).index, null);
  assert.equal(previews.length, start + 4);
  assert.equal(commands.length, requests);
  console.log('PASS: preview opt-in, 417-row viewport, scroll coalescing, independent play and release on close');
  await page.tap('.queue-open');
  await show(row(406));
  desktop.close();
  await waitFor(page, () => !document.querySelector('.queue-open') && !document.querySelector('.queue-sheet').open);
  assert.equal(await page.$$eval('.queue-row', list => list.length), 0);
  assert.equal(await isArmed(), false);
  assert.deepEqual(errors, []);
  console.log('PASS: invalidation, load error retry, stale action rejected, reopen and offline cleanup');

  // node tools/check-queue.mjs apps/web/dist --service 额外连接已编译的桌面测试程序。
  if (process.argv.includes('--service')) {
    const binary = resolve('tests/desktop/bin/Debug/net10.0-windows10.0.19041.0/win-x64/Nmrc.Desktop.Checks.exe');
    const child = spawn(binary, ['--queue-preview', base.replace('http', 'ws') + '/ws'], { windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const done = new Promise(resolve => {
      child.once('error', error => { output += error.message; resolve(-1); });
      child.once('close', resolve);
    });
    try {
      await show('.queue-open');
      await page.tap('.queue-open');
      await show(row(0));
      for (let offset = 30; offset < items.length; offset += 30) {
        await page.$eval('.queue-scroll', el => el.scrollTop = el.scrollHeight);
        await show(row(offset));
        await sleep(70);
      }
      // 连续翻页中也要传递非首尾位置。末页贴底后应提前完整露出最后一行。
      assert.match(output, /POSITION [1-3]\d\d\b/);
      await page.$eval('.queue-scroll', el => el.scrollTop = el.scrollHeight);
      for (let i = 0; i < 60 && !/POSITION 416\b/.test(output); i++) await sleep(25);
      assert.match(output, /POSITION 416\b/);
      assert.doesNotMatch(output, /SELECT|CLOSED/);
      await page.tap(row(last));
      await show(row(last) + '[aria-current="true"]:not(.is-waiting)');
      assert.deepEqual(output.match(/OPEN|SELECT \d+|CLOSED/g), ['OPEN', 'SELECT 1416', 'CLOSED']);
      assert.deepEqual(errors, []);
      console.log('PASS: Edge → relay → AppService → isolated queue, one panel from 1 to 417 and one explicit selection');
    } finally {
      if (child.stdin.writable) child.stdin.end('stop\n');
      assert.equal(await done, 0, output);
    }
  }
} finally {
  desktop?.close();
  await browser?.close();
  await server.close();
}
