/** 真 Edge + 隔离内存后端：检查控制页节点、拖动与真实状态确认，不操作播放器。 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { WebSocket } from 'ws';
import { idleState } from '@nmrc/protocol';
import { startServer } from '../apps/server/dist/index.js';

const server = await startServer({
  port: 0, host: '127.0.0.1', dbPath: ':memory:', publicBaseUrl: 'http://localhost',
  registrationToken: null, coverCacheSize: 10,
  webRoot: resolve(process.argv[2] ?? 'apps/web/dist'),
});
const base = `http://127.0.0.1:${server.port}`;
const bindingToken = 'partial-render-browser-test-token';
const deviceToken = 'partial-render-desktop-test-token';
server.store.createDevice('dev_partial', '隔离测试电脑', deviceToken, Date.now());
server.store.createBinding('bnd_partial', 'dev_partial', bindingToken, '测试浏览器', Date.now());
const sleeveIds = ['a6924dcb8f7b0d33b3ae8f724628f46e', '721497b618d5fefce0854fa8341cabd7'];
for (const id of ['cover-one', 'cover-two', ...sleeveIds]) {
  server.store.putCover(id, 'dev_partial', 'image/png', readFileSync('apps/web/public/icon-180.png'), Date.now());
}

const commands = [];
let desktop;
let browser;
let seq = 0;
let state = {
  ...idleState(seq, Date.now()), status: 'paused', volume: 24,
  track: { title: '曲目一', artist: '歌手一', album: '专辑一', coverId: 'cover-one' },
  player: { id: 'isolated-player', name: '测试播放器' },
  capabilities: { playPause: true, previous: true, next: true, seek: false, playMode: false,
    playerVolume: false, cover: true, metadata: true, album: true },
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function waitFor(page, predicate, ...args) {
  for (let i = 0; i < 70; i++) {
    if (await page.evaluate(predicate, ...args)) return;
    await sleep(100);
  }
  throw new Error('Partial-render browser check timed out');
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
      type: 'desktop.hello', protocolVersion: 1, deviceId: 'dev_partial', deviceToken,
      deviceName: '隔离测试电脑', clientVersion: '0.1.0',
    })));
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.type === 'hello.ack') { clearTimeout(timer); done(); }
      if (message.type === 'ping') socket.send(JSON.stringify({ type: 'pong', ts: message.ts }));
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
async function clickText(page, label) {
  await page.evaluate((text) => {
    const button = [...document.querySelectorAll('button')].find((node) => node.textContent === text);
    if (!button) throw new Error('Missing button: ' + text);
    button.click();
  }, label);
}

try {
  desktop = await connectDesktop();
  report();
  browser = await puppeteer.launch({
    executablePath: process.env.NMRC_BROWSER ?? 'C:////Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    headless: 'new', args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844 });
  await page.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1');
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${base}/#access=${bindingToken}`, { waitUntil: 'networkidle2' });
  await waitFor(page, () => document.querySelector('.track .title')?.textContent === '曲目一');
  await waitFor(page, () => document.querySelector('.cover-wrap img')?.complete);
  await page.evaluate(() => {
    window.saved = {
      root: document.querySelector('#app > .screen'),
      cover: document.querySelector('.cover-wrap img'),
      play: document.querySelector('.ctrl-primary'),
      slider: document.querySelector('.volume input[type="range"]'),
      previous: document.querySelector('[aria-label="上一首"]'),
      next: document.querySelector('[aria-label="下一首"]'),
    };
    window.saved.play.focus();
  });
  report({ status: 'playing', track: { ...state.track, title: '曲目二', artist: '歌手二' } });
  await waitFor(page, () => document.querySelector('.track .title')?.textContent === '曲目二');
  assert.deepEqual(await page.evaluate(() => ({
    root: window.saved.root === document.querySelector('#app > .screen'),
    cover: window.saved.cover === document.querySelector('.cover-wrap img'),
    play: window.saved.play === document.querySelector('.ctrl-primary'),
    slider: window.saved.slider === document.querySelector('.volume input[type="range"]'),
    focus: document.activeElement === window.saved.play,
  })), { root: true, cover: true, play: true, slider: true, focus: true });
  console.log('PASS: real state updates preserve controls, cover and keyboard focus');

  await page.evaluate(() => document.querySelector('.ctrl-primary').click());
  await waitFor(page, () => document.querySelector('.ctrl-primary')?.getAttribute('data-pending') === 'true');
  await waitForCommand(1);
  assert.equal(commands.at(-1)?.name, 'pause');
  assert.equal(await page.evaluate(() => document.querySelector('.ctrl-primary').getAttribute('aria-label')), '暂停');
  report({ position: 45.9, duration: 173.5 });
  await waitFor(page, () => document.querySelector('.progress-rail')?.getAttribute('aria-valuetext') === '00:45 / 02:53');
  assert.equal(await page.$eval('.ctrl-primary', el => el.dataset.pending), 'true');
  assert.equal(await page.$('.playback-progress input'), null);
  report({ position: 3602, duration: 5200 });
  await waitFor(page, () => document.querySelector('.progress-rail')?.getAttribute('aria-valuetext') === '1:00:02 / 1:26:40');
  const playTop = await page.$eval('.ctrl-primary', el => el.getBoundingClientRect().top);
  report({ position: 85, duration: 80 });
  await waitFor(page, () => !document.querySelector('.progress-rail'));
  await waitFor(page, () => document.querySelector('.progress-loading')?.textContent === '进度加载中…');
  assert.equal(await page.$eval('.ctrl-primary', el => el.getBoundingClientRect().top), playTop);
  report({ status: 'paused', position: 0, duration: 180 });
  await waitFor(page, () => document.querySelector('.progress-rail')?.getAttribute('aria-valuenow') === '0');
  assert.equal(await page.$('.progress-loading'), null, 'real progress must replace the loading placeholder');
  report({ position: null, duration: null });
  await waitFor(page, () => !document.querySelector('.progress-rail'));
  await waitFor(page, () => document.querySelector('.progress-loading')?.textContent === '进度加载中…');
  console.log('PASS: read-only progress handles hours, invalid samples, pause, missing data and loading placeholder');
  await waitFor(page, () => document.querySelector('.ctrl-primary')?.getAttribute('aria-label') === '播放');
  assert.equal(await page.evaluate(() => window.saved.play === document.querySelector('.ctrl-primary')), true);
  console.log('PASS: pending command keeps playback icon until desktop state confirms');

  assert.equal(await page.evaluate(() => !!document.querySelector('.a2hs')), true);
  await page.evaluate(() => document.querySelector('.a2hs-close').click());
  assert.equal(await page.evaluate(() => !document.querySelector('.a2hs') && window.saved.root === document.querySelector('#app > .screen')), true);
  await page.click('.device-control');
  await clickText(page, '解除绑定');
  report({ track: { ...state.track, artist: '确认期间更新' } });
  await waitFor(page, () => document.querySelector('.track .artist')?.textContent === '确认期间更新');
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('button')].some((node) => node.textContent === '确认解绑')), true);
  await page.evaluate(() => document.querySelector('.unbind-confirm button:last-child').click());
  await page.click('.connection-close');
  console.log('PASS: install-hint dismissal and unbind confirmation survive local updates');

  const slider = await page.$('.volume input[type="range"]');
  const box = await slider.boundingBox();
  assert.ok(box && box.width > 0);
  const countBeforeDrag = commands.length;
  await page.mouse.move(box.x + box.width * 0.24, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.55, box.y + box.height / 2);
  const draft = await page.evaluate(() => document.querySelector('.volume input[type="range"]').value);
  report({ volume: 2, track: { ...state.track, artist: '拖动期间更新' } });
  await waitFor(page, () => document.querySelector('.track .artist')?.textContent === '拖动期间更新');
  assert.equal(await page.evaluate(() => document.querySelector('.volume input[type="range"]').value), draft);
  assert.equal(await page.evaluate(() => document.querySelector('.volume input[type="range"]') === window.saved.slider), true);
  assert.equal(commands.length, countBeforeDrag, 'pointer movement must not send intermediate volume commands');
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2);
  const selectedVolume = Number(await page.evaluate(() => document.querySelector('.volume input[type="range"]').value));
  await page.mouse.up();
  await waitFor(page, () => document.querySelector('.volume input[type="range"]')?.getAttribute('data-pending') === 'true');
  await waitForCommand(countBeforeDrag + 1);
  assert.equal(commands.length, countBeforeDrag + 1);
  assert.deepEqual({ name: commands.at(-1)?.name, volume: commands.at(-1)?.volume }, { name: 'setVolume', volume: selectedVolume });
  report({ volume: selectedVolume });
  await waitFor(page, () => !document.querySelector('.volume input[type="range"]')?.hasAttribute('data-pending'));
  console.log('PASS: native range drag continues across desktop updates and sends once on release');

  assert.equal(await page.$('.volume-targets'), null);
  const oldPlayer = state.player;
  const oldCaps = state.capabilities;
  const playerVolume = { player: { id: 'cloudmusic', name: '网易云音乐' },
    capabilities: { ...oldCaps, playerVolume: true }, playerVolume: 68, playerMuted: false };
  const noPlayerVolume = { player: oldPlayer, capabilities: oldCaps, playerVolume: null, playerMuted: null };
  const targetSystem = '.volume-targets button:first-child';
  const targetPlayer = '.volume-targets button:last-child';
  const beforeApp = commands.length;
  report(playerVolume);
  await waitFor(page, () => document.querySelector('.volume-targets [aria-pressed=true]')?.textContent === '系统');
  assert.equal(await page.$eval('.volume input', el => el.value), String(selectedVolume));
  await page.focus(targetPlayer);
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval(targetPlayer, el => el === document.activeElement && el.getAttribute('aria-pressed') === 'true'), true);
  assert.equal(await page.evaluate(() => document.querySelectorAll('.volume input[type=range]').length), 1);
  assert.equal(await page.$eval('.volume input', el => el.value), '68');
  assert.equal(await page.$('.volume .mute'), null);
  assert.equal(commands.length, beforeApp, 'switching target must only change the view');
  await page.focus('.volume input');
  await page.keyboard.press('ArrowLeft');
  await waitForCommand(beforeApp + 1);
  assert.equal(commands.at(-1).name, 'setPlayerVolume');
  assert.equal(commands.at(-1).volume, 67);
  report({ volume: 38 });
  await page.click(targetSystem);
  await waitFor(page, () => document.querySelector('.volume input')?.value === '38');
  assert.equal(await page.$eval('.volume input', el => el.hasAttribute('data-pending')), false);
  assert.equal(await page.$eval('.mute', el => el.getAttribute('aria-label')), '系统静音');
  await page.click(targetPlayer);
  assert.equal(await page.$eval('.volume .value', el => el.textContent), '68%');
  assert.equal(await page.$eval('.volume input', el => el.hasAttribute('data-pending')), true);
  report({ playerVolume: 67 });
  await waitFor(page, () => document.querySelector('.volume .value')?.textContent === '67%' &&
    !document.querySelector('.volume input').hasAttribute('data-pending'));
  report({ playerVolume: 0, playerMuted: true });
  await waitFor(page, () => document.querySelector('.volume input')?.value === '0' &&
    document.querySelector('.volume-note[role=status]')?.textContent === '网易云已静音');
  assert.equal(commands.length, beforeApp + 1);
  console.log('PASS: one volume slider switches locally via keyboard and tap, keeps pending readback isolated and distinguishes app mute');

  report({ playerVolume: 68, playerMuted: false });
  await waitFor(page, () => document.querySelector('.volume input')?.value === '68');
  const appBox = await (await page.$('.volume input')).boundingBox();
  await page.mouse.move(appBox.x + appBox.width * .68, appBox.y + appBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(appBox.x + appBox.width * .25, appBox.y + appBox.height / 2);
  report(noPlayerVolume);
  await waitFor(page, () => !document.querySelector('.volume-targets'));
  await page.mouse.up();
  assert.equal(await page.$eval('.volume input', el => el.value), '38');
  assert.equal(await page.$eval('.volume input', el => el === window.saved.slider), true);
  assert.equal(commands.length, beforeApp + 1, 'losing the player mid-gesture must not redirect to system volume');
  await page.click('.mute');
  await waitForCommand(beforeApp + 2);
  assert.equal(commands.at(-1).name, 'toggleMute');
  report({ muted: true });
  await waitFor(page, () => document.querySelector('.mute')?.getAttribute('aria-label') === '取消系统静音');
  report({ muted: false });
  console.log('PASS: losing application audio during drag cancels safely, restoring the system slider and mute control');

  // 松手后应用音量可能暂时消失。即使系统音量碰巧等于目标值，也不能替网易云确认。
  const beforeLoss = commands.length;
  for (const rejected of [true, false]) {
    report(playerVolume);
    await waitFor(page, () => !!document.querySelector('.volume-targets'));
    await page.click(targetPlayer);
    await page.focus('.volume input');
    await page.keyboard.press('ArrowLeft');
    await waitForCommand(beforeLoss + (rejected ? 1 : 2));
    const { name, volume, commandId } = commands.at(-1);
    assert.deepEqual({ name, volume }, { name: 'setPlayerVolume', volume: 67 });
    report({ ...noPlayerVolume, volume: 67 });
    await waitFor(page, () => !document.querySelector('.volume-targets') && window.saved.slider.value === '67');
    assert.equal(await page.$eval('.volume input', el => el === window.saved.slider && !el.hasAttribute('data-pending')), true);
    if (rejected) {
      desktop.send(JSON.stringify({ type: 'desktop.command.result', result: {
        commandId, ok: false, error: '网易云音量调整失败', executedAt: Date.now(),
      } }));
      await waitFor(page, () => document.querySelector('.toast')?.textContent.includes('网易云音量调整失败'));
    } else {
      report(playerVolume);
      await waitFor(page, () => !!document.querySelector('.volume-targets'));
      await page.click(targetPlayer);
      assert.equal(await page.$eval('.volume input', el => el.hasAttribute('data-pending')), true);
      assert.equal(await page.$eval('.volume .value', el => el.textContent), '68%');
      report({ playerVolume: 67 });
      await waitFor(page, () => document.querySelector('.volume .value')?.textContent === '67%' &&
        !document.querySelector('.volume input')?.hasAttribute('data-pending'));
    }
  }
  report({ ...noPlayerVolume, volume: 38 });
  await waitFor(page, () => !document.querySelector('.volume-targets'));
  assert.equal(commands.length, beforeLoss + 2, 'lost application audio must not trigger a system volume command');
  console.log('PASS: missing app volume preserves late errors and waits for a matching app readback');

  const seekToken = 'a'.repeat(32);
  const seekCaps = { ...state.capabilities, seek: true };
  const seekCount = commands.length;
  report({ capabilities: seekCaps, position: 31, duration: 120 });
  await waitFor(page, () => !!document.querySelector('.progress-rail'));
  assert.equal(await page.$('.seek-slider'), null, 'legacy seek flag alone cannot enable commands');
  report({ seekToken });
  await waitFor(page, () => !!document.querySelector('.seek-slider:enabled'));
  const seekBox = await (await page.$('.seek-slider')).boundingBox();
  assert.ok(seekBox && seekBox.height >= 44);
  const moveSeek = ratio => page.mouse.move(seekBox.x + seekBox.width * ratio, seekBox.y + seekBox.height / 2);
  await moveSeek(.25);
  await page.mouse.down();
  await moveSeek(.75);
  const proposed = Number(await page.$eval('.seek-slider', el => el.value));
  assert.ok(proposed > 80 && proposed < 100);
  report({ position: 32 });
  await waitFor(page, () => document.querySelector('.progress-rail')?.getAttribute('aria-valuenow') === '32');
  assert.equal(await page.$eval('.seek-slider', el => Number(el.value)), proposed);
  assert.ok(await page.$eval('.seek-hint', el => el.textContent.startsWith('预览')));
  assert.equal(commands.length, seekCount);
  await page.mouse.up();
  await waitForCommand(seekCount + 1);
  const seekCommand = commands.at(-1);
  assert.equal(seekCommand.name, 'seek');
  assert.equal(seekCommand.position, proposed);
  assert.equal(seekCommand.seekToken, seekToken);
  assert.equal(await page.$eval('.seek-slider', el => el.disabled && el.value === '32'), true);
  report({ position: proposed });
  await waitFor(page, value => document.querySelector('.seek-slider')?.value === String(value), proposed);
  assert.equal(await page.$eval('.seek-slider', el => el.disabled), true, 'position alone cannot confirm');
  desktop.send(JSON.stringify({type:'desktop.command.result',result:{commandId:seekCommand.commandId,ok:true,executedAt:Date.now()}}));
  await waitFor(page, () => !!document.querySelector('.seek-slider:enabled'));
  await page.focus('.seek-slider');
  await page.keyboard.press('End');
  await waitForCommand(seekCount + 2);
  assert.equal(commands.at(-1).position, 119);
  desktop.send(JSON.stringify({type:'desktop.command.result',result:{commandId:commands.at(-1).commandId,ok:true,executedAt:Date.now()}}));
  report({ position: 35 });
  await waitFor(page, () => document.querySelector('.seek-slider')?.value === '35');
  assert.equal(await page.$eval('.seek-slider', el => el.disabled), true);
  report({ position: 119 });
  await waitFor(page, () => !!document.querySelector('.seek-slider:enabled'));
  await moveSeek(.4);
  await page.mouse.down();
  await moveSeek(.6);
  report({ position: 7, seekToken: 'b'.repeat(32) });
  await waitFor(page, () => document.querySelector('.seek-slider')?.value === '7');
  await page.mouse.up();
  await moveSeek(.3);
  await page.mouse.down();
  report({ capabilities: oldCaps, seekToken:null, position:null, duration:null });
  await waitFor(page, () => !document.querySelector('.seek-slider'));
  await page.mouse.up();
  await sleep(100);
  assert.equal(commands.length, seekCount + 2, 'switching tracks or losing a timeline must cancel the drag');
  console.log('PASS: seek is track-bound, previews while dragging, waits for readback and result, and cancels stale gestures');

  report({ sleepTimerRemainingSec: 60 });
  await waitFor(page, () => document.querySelector('.timer-remain')?.textContent === '1 分钟 后暂停');
  await page.evaluate(() => { window.saved.timer = document.querySelector('.timer-remain'); });
  report({ sleepTimerRemainingSec: 59 });
  await waitFor(page, () => document.querySelector('.timer-remain')?.textContent === '59 秒 后暂停');
  assert.equal(await page.evaluate(() => window.saved.timer === document.querySelector('.timer-remain')), true);
  console.log('PASS: timer-only snapshots update the same countdown node');

  await page.click('.ctrl-primary');
  const pendingBeforeCachedTick = await page.$eval('.ctrl-primary', el => el.getAttribute('data-pending'));
  assert.equal(pendingBeforeCachedTick, 'true');
  desktop.send(JSON.stringify({ type: 'desktop.state', state: { ...state, sleepTimerRemainingSec: 58 } }));
  await waitFor(page, () => document.querySelector('.timer-remain')?.textContent === '58 秒 后暂停');
  assert.equal(await page.$eval('.ctrl-primary', el => el.getAttribute('data-pending')), 'true', 'cached playback plus timer tick cannot confirm a new playback command');
  report({ status: 'playing' });
  await waitFor(page, () => !document.querySelector('.ctrl-primary')?.hasAttribute('data-pending'));

  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.timer button')].some(el => el.textContent === '再加 10 分钟')), false,
    'old desktop snapshots must not expose unsupported extension');
  await page.click('.timer-custom summary');
  const timerCount = commands.length;
  for (const invalid of ['0', '181', '1.5', '']) {
    await page.evaluate(value => { document.querySelector('.timer-form input').value = value; document.querySelector('.timer-form').requestSubmit(); }, invalid);
    assert.equal(await page.$eval('.timer-error', el => el.textContent), '请输入 1–180 的整数');
  }
  assert.equal(commands.length, timerCount, 'invalid custom durations must never send a command');
  const submitCustom = () => page.evaluate(() => {
    document.querySelector('.timer-form input').value = '37';
    document.querySelector('.timer-form').requestSubmit();
  });
  await submitCustom();
  await waitForCommand(timerCount + 1);
  assert.equal(commands.at(-1).minutes, 37);
  report({ volume: state.volume });
  await sleep(100);
  assert.equal(await page.$eval('.timer-form button', el => el.disabled), true, 'unrelated state must not confirm timer setting');
  assert.equal(await page.evaluate(() => localStorage.getItem('nmrc.sleepTimerMinutes.v1')), null);
  desktop.send(JSON.stringify({ type: 'desktop.command.result', result: {
    commandId: commands.at(-1).commandId, ok: false, error: '隔离测试：定时未接受', executedAt: Date.now(),
  } }));
  await waitFor(page, () => !document.querySelector('.timer-form button')?.disabled);
  assert.equal(await page.evaluate(() => localStorage.getItem('nmrc.sleepTimerMinutes.v1')), null);
  await submitCustom();
  await waitForCommand(timerCount + 2);
  assert.equal(await page.$eval('.toast', el => el.textContent.includes('隔离测试：定时未接受')), false, 'retry must replace a stale failure with its own pending feedback');
  desktop.send(JSON.stringify({ type: 'desktop.command.result', result: {
    commandId: commands.at(-1).commandId, ok: true, executedAt: Date.now(),
  } }));
  report({ sleepTimerRemainingSec: 37 * 60, sleepTimerCanExtend: true });
  await waitFor(page, () => document.querySelector('.timer-remain')?.textContent === '37 分钟 后暂停');
  assert.equal(await page.evaluate(() => localStorage.getItem('nmrc.sleepTimerMinutes.v1')), '37');
  console.log('PASS: custom timer validates bounds, waits for desktop confirmation and remembers only successful choices');

  mkdirSync('.temp/listening-layouts', { recursive: true });
  for (const [width, height] of [[390, 844], [360, 640], [844, 390]]) {
    await page.setViewport({ width, height });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.$eval('.statusbar', el => el.getBoundingClientRect().top >= 0), true);
    await page.screenshot({ path: `.temp/listening-layouts/custom-${width}x${height}.png`, fullPage: true });
  }
  await page.setViewport({ width: 390, height: 844 });
  console.log('PASS: custom timer stays within portrait and landscape layouts at narrow sizes');

  await page.reload({ waitUntil: 'networkidle2' });
  await waitFor(page, () => document.querySelector('.timer-form input')?.value === '37');
  await page.evaluate(() => {
    window.saved = { root: document.querySelector('#app > .screen'), slider: document.querySelector('.volume input[type="range"]'),
      previous: document.querySelector('[aria-label="上一首"]'), next: document.querySelector('[aria-label="下一首"]') };
  });
  await clickText(page, '再加 10 分钟');
  await waitForCommand(timerCount + 3);
  assert.equal(commands.at(-1).name, 'extendSleepTimer');
  assert.equal(commands.at(-1).minutes, 10);
  assert.equal(await page.$eval('.timer-remain', el => el.textContent), '37 分钟 后暂停', 'extension cannot optimistically alter countdown');
  desktop.send(JSON.stringify({ type: 'desktop.command.result', result: {
    commandId: commands.at(-1).commandId, ok: true, executedAt: Date.now(),
  } }));
  report({ sleepTimerRemainingSec: 47 * 60 });
  await waitFor(page, () => document.querySelector('.timer-remain')?.textContent === '47 分钟 后暂停');
  report({ sleepTimerRemainingSec: 171 * 60 });
  await waitFor(page, () => [...document.querySelectorAll('.timer button')].find(el => el.textContent === '再加 10 分钟')?.disabled);
  report({ sleepTimerRemainingSec: null });
  await waitFor(page, () => !document.querySelector('.timer-remain'));
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.timer button')].some(el => el.textContent === '再加 10 分钟')), false);
  console.log('PASS: remembered custom timer survives reopening; extension follows confirmed state, respects maximum and hides when inactive');

  assert.equal(await page.$('.mode-icon, .shuffle-icon'), null, 'unsupported modes must stay hidden');
  report({ capabilities: { ...state.capabilities, playMode: true, repeatMode: true, shuffle: true },
    repeatMode: 'off', shuffleEnabled: false });
  const modeIs = async (key) => waitFor(page, (value) => {
    const icon = document.querySelector('.mode-icon');
    return icon?.dataset.mode === value && !icon.disabled && !icon.hasAttribute('data-pending');
  }, key);
  await modeIs('off');
  let modeCount = commands.length;
  await page.click('.mode-icon');
  await waitForCommand(++modeCount);
  assert.equal(commands.at(-1).name, 'setRepeatMode');
  assert.equal(commands.at(-1).repeatMode, 'all');
  report({ volume: state.volume });
  await sleep(150);
  assert.equal(await page.$eval('.mode-icon', el => el.dataset.mode === 'off' && el.disabled), true);
  report({ repeatMode: 'all' });
  await modeIs('all');
  await page.click('.shuffle-icon');
  await waitForCommand(++modeCount);
  assert.equal(commands.at(-1).name, 'setShuffle');
  assert.equal(commands.at(-1).shuffleEnabled, true);
  assert.equal(await page.$eval('.shuffle-icon', el => el.getAttribute('aria-pressed')), 'false');
  report({ shuffleEnabled: true });
  await waitFor(page, () => document.querySelector('.shuffle-icon')?.getAttribute('aria-pressed') === 'true');
  await modeIs('all');
  const genericCaps = state.capabilities;
  report({ capabilities: { ...genericCaps, exclusivePlayMode: true }, repeatMode: 'one', shuffleEnabled: false });
  await modeIs('one');
  assert.equal(await page.$('.play-modes, .shuffle-icon'), null);
  assert.equal(await page.$eval('.timer', el => el.hidden), true);
  await page.click('.sleep-icon');
  await waitFor(page, () => !document.querySelector('.timer').hidden);
  await page.click('.sleep-icon');
  await page.focus('.mode-icon');
  for (const [from, to] of [['one', 'shuffle'], ['shuffle', 'off'], ['off', 'all'], ['all', 'one']]) {
    await page.keyboard.press('Enter');
    await waitForCommand(++modeCount);
    const command = commands.at(-1);
    if (to === 'shuffle') {
      assert.equal(command.name, 'setShuffle');
      assert.equal(command.shuffleEnabled, true);
    } else {
      assert.equal(command.name, 'setRepeatMode');
      assert.equal(command.repeatMode, to);
    }
    report({ volume: 31 });
    await sleep(130);
    assert.equal(await page.$eval('.mode-icon', el => el.dataset.mode), from);
    assert.equal(await page.$eval('.mode-icon', el => el.disabled), true);
    report({ repeatMode: to === 'shuffle' ? 'off' : to, shuffleEnabled: to === 'shuffle' });
    await modeIs(to);
    await page.focus('.mode-icon');
  }
  for (const [width, height] of [[390, 844], [360, 640], [320, 568], [844, 390]]) {
    await page.setViewport({ width, height });
    assert.equal(await page.evaluate(() => {
      const icon = document.querySelector('.mode-icon').getBoundingClientRect();
      const prev = document.querySelector('[aria-label="上一首"]').getBoundingClientRect();
      const main = document.querySelector('.ctrl-primary').getBoundingClientRect();
      const panel = document.querySelector('.player-panel').getBoundingClientRect();
      const center = innerWidth > innerHeight ? panel.left + panel.width / 2 : innerWidth / 2;
      return icon.width >= 44 && icon.height >= 44 && icon.right <= prev.left + 1 &&
        Math.abs(main.left + main.width / 2 - center) < 1 && document.documentElement.scrollWidth <= innerWidth;
    }), true);
  }
  console.log('PASS: one icon cycles four verified modes and remains aligned at phone widths');
  report({ capabilities: genericCaps, repeatMode: null, shuffleEnabled: null });
  await waitFor(page, () => !document.querySelector('.mode-icon, .shuffle-icon'));
  report({ repeatMode: 'one', shuffleEnabled: true });
  await modeIs('one');
  await page.click('.mode-icon');
  await waitForCommand(++modeCount);
  desktop.send(JSON.stringify({ type: 'desktop.command.result', result: {
    commandId: commands.at(-1).commandId, ok: false, error: '测试播放器拒绝切换', executedAt: Date.now(),
  } }));
  await modeIs('one');
  console.log('PASS: independent shuffle, pending state, rejection and unknown mode handling');

  report({ capabilities: { ...state.capabilities, previous: false, next: false, album: false } });
  await waitFor(page, () => !document.querySelector('[aria-label="上一首"]') && !document.querySelector('[aria-label="下一首"]'));
  assert.equal(await page.evaluate(() => document.querySelector('.track').textContent.includes('专辑一')), false);
  report({ capabilities: { ...state.capabilities, previous: true, next: true } });
  await waitFor(page, () => !!document.querySelector('[aria-label="上一首"]'));
  assert.equal(await page.evaluate(() => window.saved.previous === document.querySelector('[aria-label="上一首"]') && window.saved.next === document.querySelector('[aria-label="下一首"]')), true);
  report({...playerVolume, position: 23, duration: 120});
  await waitFor(page, () => !!document.querySelector('.progress-rail'));
  desktop.close();
  await waitFor(page, () => document.querySelector('.statusbar')?.textContent.includes('电脑离线'));
  assert.equal(await page.$('.progress-rail'), null);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('.controls button, .volume button, .volume input, .timer button')].every((node) => node.disabled)), true);
  assert.equal(await page.evaluate(() => document.querySelector('#app > .screen') === window.saved.root), true);
  console.log('PASS: capabilities and offline state update in place and disable all playback controls');

  desktop = await connectDesktop();
  report({ track: { ...state.track, title: '恢复后曲目', coverId: 'cover-two' } });
  await waitFor(page, () => document.querySelector('.track .title')?.textContent === '恢复后曲目' && !document.querySelector('.ctrl-primary')?.disabled);
  assert.equal(await page.evaluate(() => document.querySelector('.cover-wrap img')?.getAttribute('src').endsWith('/cover-two')), true);
  assert.equal(await page.evaluate(() => window.saved.root === document.querySelector('#app > .screen') && window.saved.slider === document.querySelector('.volume input[type="range"]')), true);
  for (const coverId of [...sleeveIds, 'cover-one']) {
    report({ track: { ...state.track, coverId } });
    await waitFor(page, (id) => {
      const img = document.querySelector('.cover-wrap img');
      return img?.src.endsWith('/' + id) && img.naturalWidth > 0;
    }, coverId);
    const crop = await page.evaluate(() => {
      const frame = document.querySelector('.cover-wrap').getBoundingClientRect();
      const img = document.querySelector('.cover-wrap img').getBoundingClientRect();
      return { top: (frame.top - img.top) / img.height, bottom: Math.abs(frame.bottom - img.bottom) };
    });
    assert.ok(crop.bottom < 1);
    assert.ok(coverId === 'cover-one' ? crop.top === 0 : crop.top >= 0.14 && crop.top < 0.15);
  }
  console.log('PASS: only the two sleeve covers are reframed, including after a track change');
  // Hold the first decode, switch away, then revisit the same URL before releasing it.
  // The old callback must not win even though the URL matches the current selection.
  await waitFor(page, () => document.querySelectorAll('.cover-wrap img').length === 1 &&
    document.querySelector('.cover-wrap img.is-ready')?.src.endsWith('/cover-one'));
  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode;
    window.delayed = [];
    HTMLImageElement.prototype.decode = async function () {
      await decode.call(this);
      if (this.closest('.cover-wrap') && this.src.endsWith('/cover-two')) {
        await new Promise(resolve => window.delayed.push({ image: this, resolve }));
      }
    };
    window.restoreDecode = () => { HTMLImageElement.prototype.decode = decode; };
  });
  const updateCover = coverId => report({ track: { ...state.track, coverId } });
  updateCover('cover-two');
  await waitFor(page, () => window.delayed.length === 1);
  assert.equal(await page.evaluate(() => document.querySelector('.cover-wrap img.is-ready')?.src.endsWith('/cover-one')), true);
  updateCover(null);
  await waitFor(page, () => !!document.querySelector('.cover-wrap[data-loading] .placeholder'));
  updateCover('cover-two');
  await waitFor(page, () => window.delayed.length === 2);
  await page.evaluate(() => window.delayed[0].resolve());
  await sleep(300);
  assert.equal(await page.evaluate(() => !window.delayed[0].image.isConnected &&
    !!document.querySelector('.cover-wrap[data-loading] .placeholder') &&
    !!document.querySelector('.cover-wrap img.cover-pending')), true);
  await page.evaluate(() => { window.restoreDecode(); window.delayed[1].resolve(); });
  await waitFor(page, () => {
    const frame = document.querySelector('.cover-wrap');
    const active = frame.querySelector('img.is-ready');
    return active === window.delayed[1].image && frame.childElementCount === 1 &&
      getComputedStyle(active).opacity === '1' && !frame.hasAttribute('data-loading');
  });
  console.log('PASS: slow decode retains the previous cover or placeholder and late same-URL frames cannot replace it');
  // 用浏览器时钟跳变模拟长时间挂起。回前台的一刻，失活连接上的旧控件必须立即禁用。
  const sentBeforeResume = commands.length;
  const suspended = await page.evaluate(() => {
    const now = Date.now;
    try {
      Date.now = () => now() + 300_000;
      document.dispatchEvent(new Event('visibilitychange'));
      return {
        disabled: document.querySelector('.ctrl-primary').disabled,
        reconnecting: document.querySelector('.statusbar').dataset.state === 'reconnecting',
      };
    } finally { Date.now = now; }
  });
  assert.deepEqual(suspended, { disabled: true, reconnecting: true });
  await waitFor(page, () => document.querySelector('.track .title')?.textContent === '恢复后曲目' &&
    !document.querySelector('.ctrl-primary').disabled);
  assert.equal(commands.length, sentBeforeResume);
  await page.click('[aria-label="下一首"]');
  await waitForCommand(sentBeforeResume + 1);
  assert.equal(commands.at(-1).name, 'next');
  report({ track: { ...state.track, title: '前台切歌确认' } });
  await waitFor(page, () => document.querySelector('.track .title')?.textContent === '前台切歌确认');
  assert.equal(commands.length, sentBeforeResume + 1);
  console.log('PASS: simulated sleep rejects stale controls, reconnects without replay and relays one new command');
  desktop.send(JSON.stringify({ type: 'desktop.revoke', bindingId: 'bnd_partial' }));
  await waitFor(page, () => document.querySelector('h1')?.textContent === '授权已失效');
  assert.equal(await page.evaluate(() => !!document.querySelector('.controls')), false);
  assert.equal(await page.evaluate(() => localStorage.getItem('nmrc.bindingToken')), null);
  assert.equal(errors.length, 0, errors.join(';'));
  mkdirSync('.temp/partial-render-checks', { recursive: true });
  await page.screenshot({ path: '.temp/partial-render-checks/revoked.png' });
  console.log('PASS: reconnect updates cover selectively and revocation replaces the control page');
} finally {
  desktop?.close();
  await browser?.close();
  await server.close();
}
