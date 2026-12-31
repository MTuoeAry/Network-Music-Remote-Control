/** Local-only visual fixtures using the real UI modules; never contacts a relay or stores real credentials. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';

const output = resolve(process.argv[2] ?? 'doc/evidence/pwa-ui-20261211');
const temporary = resolve('.temp/pwa-ui');
await mkdir(output, { recursive: true });
await mkdir(temporary, { recursive: true });
const entry = resolve(temporary, 'entry.ts');
await writeFile(entry, `
import * as view from '../../apps/web/src/view';
import {createScanner} from '../../apps/web/src/scanner';
import {idleState} from '@nmrc/protocol';
let cleanup = () => {};
window.actions = [];
window.show = async (scene) => {
  cleanup(); cleanup = () => {};
  const app = document.getElementById('app');
  const action = (name) => window.actions.push(name);
  const bind = (extra = {}) => view.renderBindInput({onSubmit: c => action('bind:' + c), onCancel: () => action('back'),
    onScan: () => action('scan'), cloud: true, error: null, busy: false, ...extra});
  let node;
  if (scene === 'onboarding') node = view.renderOnboarding({onStart: () => action('scan'), onManual: () => action('manual')});
  else if (scene === 'manual') node = bind();
  else if (scene === 'manual-error') node = bind({error: '绑定码已失效，请在电脑上重新生成。', standalone: true});
  else if (scene === 'pending') node = bind({busy: true, notice: '核对码 123456，请在电脑上确认此次绑定。'});
  else if (scene === 'submitting') node = bind({busy: true});
  else if (scene === 'loading') node = view.renderLoading();
  else if (scene === 'recovery') node = view.renderLoading('正在恢复连接…', '暂时无法连接云端，正在重试。已有授权会保留。');
  else if (scene === 'revoked') node = view.renderRevoked({onRebind: () => action('rebind')});
  else if (scene.startsWith('scanner')) {
    navigator.mediaDevices.getUserMedia = async () => {
      if (scene === 'scanner-starting') return await new Promise(() => {});
      if (scene === 'scanner-denied') throw new DOMException('test denied', 'NotAllowedError');
      if (scene === 'scanner-unavailable') throw new DOMException('test missing camera', 'NotFoundError');
      if (scene === 'scanner-error') throw new DOMException('test camera busy', 'NotReadableError');
      const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 480;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#50655c'; ctx.fillRect(0, 0, 640, 480);
      ctx.strokeStyle = '#95b4a0'; ctx.lineWidth = 3; ctx.strokeRect(125, 90, 390, 300);
      ctx.fillStyle = '#d3e2d8'; ctx.font = '20px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('LOCAL CAMERA FIXTURE', 320, 245);
      return canvas.captureStream(1);
    };
    const scanner = createScanner(location.origin, c => action('qr:' + c), () => action('manual'), () => action('back'));
    node = scanner.element; cleanup = scanner.dispose;
    app.replaceChildren(node);
    if (scene === 'scanner-starting') void scanner.start();
    else await scanner.start();
    if (scene === 'scanner-paused' || scene === 'scanner-image-error') window.dispatchEvent(new Event('pagehide'));
    return;
  } else {
    const main = view.createMainView({onQueuePreview: () => {}, onGetQueue: () => action('queue'), serverBase: location.origin, cloud: true, onCommand: name => action(name),
      onVolume: (name, value) => action(name + ':' + value), onUnbind: () => action('unbind'), onDismissA2hs: () => action('dismiss')});
    const playback = {...idleState(1, Date.now()), status: 'playing', volume: 36,
      track: {title: scene === 'long-text' ? '用于检查超长标题是否仍能保持完整布局的本地测试曲目' : '本地界面测试曲目', artist: '界面验收 · 非实时播放', album: '示例封面', coverId: 'fixture-cover'},
      player: {id: 'fixture', name: '测试播放器'}, capabilities: {playPause: true, previous: true, next: true,
        seek: false, playMode: false, playerVolume: false, cover: true, metadata: true, album: true}};
    if (scene === 'empty' || scene === 'no-session') { playback.track = null; playback.player = null; }
    if (scene === 'no-session') playback.status = 'idle';
    if (scene === 'timer-active') { playback.sleepTimerRemainingSec = 2220; playback.sleepTimerCanExtend = true; }
    if (scene.startsWith('netease-')) {
      playback.player = {id:'cloudmusic', name:'网易云音乐'};
      Object.assign(playback.capabilities, {playMode:true, repeatMode:true, shuffle:true, exclusivePlayMode:true, playerVolume:true, seek:true});
      Object.assign(playback, {repeatMode:'one', shuffleEnabled:false, position:49.1, duration:183.2, seekToken:"1".repeat(32), playerVolume:68, playerMuted:false});
    }
    if (scene === 'netease-queue') {
      playback.queue = {token:'2'.repeat(32), currentId:'1', currentIndex:0, total:417, canPlay:true, canInsert:true};
      playback.track.title = '海岸来信';
      playback.track.artist = 'North of Blue';
      playback.track.album = '潮汐与风';
    }
    if (scene === 'modes') { playback.capabilities.repeatMode = true; playback.capabilities.shuffle = true; playback.repeatMode = 'one'; playback.shuffleEnabled = false; }
    const state = {link: scene === 'reconnecting' ? 'reconnecting' : 'online', deviceOnline: scene !== 'offline',
      deviceName: scene === 'long-text' ? '一台拥有非常非常长名称的隔离测试电脑' : '本地测试电脑', playback: scene === 'no-state' ? null : playback,
      pending: scene === 'command-pending' ? {name:'pause', commandId:'fixture', startedAt:Date.now()} : null,
      revoked: false, error: scene === 'command-error' ? '电脑未确认此操作，请稍后重试。' : null};
    main.update(state, scene === 'install-hint');
    window.playbackFixture = playback;
    window.updateFixture = (patch) => main.update({...state, ...patch}, false);
    node = main.element; cleanup = main.dispose;
    if (scene === 'netease-volume') node.querySelector('.volume-targets button:last-child').click();
  }
  app.replaceChildren(node);
  if (scene === 'timer-custom' || scene === 'timer-invalid') {
    node.querySelector('details').open = true;
    if (scene === 'timer-invalid') { node.querySelector('input[type=number]').value = '0'; node.querySelector('form').requestSubmit(); }
  }
  if (scene === 'unbind') {
    node.querySelector('.device-control').click();
    node.querySelector('.footer button').click();
  }
};
`);
const script = (await build({entryPoints: [entry], bundle: true, write: false, format: 'iife', platform: 'browser'})).outputFiles[0].text;
const cover = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600"><rect width="600" height="600" fill="#d1d8c9"/><circle cx="310" cy="290" r="206" fill="#4a6253"/><path d="M110 600V240l180 360m20 0V80l180 520" fill="#e7dabe"/><text x="40" y="552" font-family="sans-serif" font-size="23" letter-spacing="5" fill="#233e30">LOCAL UI FIXTURE</text></svg>`;
await writeFile(resolve(temporary, 'not-a-qr.svg'), cover);
const server = createServer(async (req, res) => {
  if (req.url === '/fixture.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(script); }
  else if (req.url === '/queue.css') { res.setHeader('Content-Type', 'text/css'); res.end(await readFile('apps/web/src/queue.css')); }
  else if (req.url === '/styles.css') { res.setHeader('Content-Type', 'text/css'); res.end(await readFile('apps/web/src/styles.css')); }
  else if (req.url.startsWith('/api/cover/')) { res.setHeader('Content-Type', 'image/svg+xml'); res.end(cover); }
  else if (req.url === '/brand.svg') { res.setHeader('Content-Type', 'image/svg+xml'); res.end(await readFile('apps/web/public/brand.svg')); }
  else { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/queue.css"><div id="app"></div><script src="/fixture.js"></script></html>'); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
let browser;
const results = [], errors = [];
try {
  browser = await puppeteer.launch({executablePath: process.env.NMRC_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: true});
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2});
  await page.goto(`http://127.0.0.1:${server.address().port}`, {waitUntil: 'networkidle0'});
  const scenes = ['onboarding','manual','manual-error','pending','submitting','loading','recovery','revoked',
    'scanner-starting','scanner-active','scanner-paused','scanner-denied','scanner-unavailable','scanner-error','scanner-image-error',
    'player','offline','reconnecting','empty','no-state','no-session','timer-custom','timer-invalid','timer-active','modes','netease-modes','netease-volume','netease-queue',
    'command-pending','command-error','install-hint','unbind','long-text'];
  async function show(scene) {
    await page.evaluate(scene => window.show(scene), scene);
    if (scene === 'scanner-image-error') {
      await (await page.$('input[type=file]')).uploadFile(resolve(temporary,'not-a-qr.svg'));
      await page.waitForFunction(() => document.querySelector('.scanner-notice')?.textContent.includes('未找到有效'));
    }
    await page.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map(img => img.decode().catch(() => {}))); });
    // Paint after the scanner's play promise and async DOM changes.
    await new Promise(r => setTimeout(r, 60));
  }
  async function layout(scene, theme, width, height, safeBottom = 0) {
    const result = await page.evaluate(() => {
      const visible = el => el.checkVisibility({checkVisibilityCSS: true});
      return {overflow: document.documentElement.scrollWidth > innerWidth,
        shortTargets: [...document.querySelectorAll('button, summary, input:not([type=file]), .scanner-file')]
          .filter(visible).filter(el => el.getBoundingClientRect().height < 43).map(el => el.getAttribute('aria-label') || el.textContent),
        height: document.documentElement.scrollHeight};
    });
    if (scene === 'netease-modes' || scene === 'netease-volume') {
      assert.equal(await page.$eval('.seek-slider', el => el.max), '183');
      const selected = await page.evaluate(() => ({
        sliders: document.querySelectorAll('.volume input[type=range]').length,
        level: document.querySelector('.volume input').value,
        target: document.querySelector('.volume-targets [aria-pressed=true]').textContent
      }));
      assert.deepEqual(selected, scene === 'netease-modes'
        ? {sliders:1, level:'36', target:'系统'} : {sliders:1, level:'68', target:'网易云'});
    }
    if (scene === 'netease-queue') {
      const actual = await page.evaluate(() => {
        const bottom = sel => Math.ceil(document.querySelector(sel).getBoundingClientRect().bottom);
        return {queue: bottom('.queue-open'), controls: bottom('.controls'), targets: bottom('.volume-targets')};
      });
      result.bottom = actual;
      assert.ok(result.height <= height, `player needs scrolling at ${width}×${height} (${result.height}px)`);
      assert.ok(Math.max(...Object.values(actual)) <= height - safeBottom, 'player controls above bottom inset');
    }
    if (scene === 'no-state') assert.ok(await page.$eval('.ctrl-primary', el => el.disabled));
    assert.equal(result.overflow, false, `${scene}/${theme}/${width}: horizontal overflow`);
    assert.deepEqual(result.shortTargets, [], `${scene}/${theme}/${width}: short touch target`);
    results.push({scene, theme, width, height, ...result});
  }
  for (const theme of ['dark','light']) {
    console.log(`Checking ${theme} primary pages and states`);
    await page.emulateMediaFeatures([{name: 'prefers-color-scheme', value: theme}]);
    for (const scene of scenes) {
      await show(scene); await layout(scene, theme, 390, 844);
      await page.screenshot({path: resolve(output, `${scene}-${theme}.png`), fullPage: true});
    }
  }
  for (const [width, height] of [[320,568],[360,640],[430,932],[844,390],[568,320]]) {
    console.log(`Checking ${width}×${height} layouts`);
    await page.setViewport({width, height, isMobile: true, hasTouch: true});
    for (const theme of ['dark','light']) {
      await page.emulateMediaFeatures([{name:'prefers-color-scheme',value:theme}]);
      for (const scene of ['onboarding','manual-error','scanner-paused','player','netease-modes','netease-volume','netease-queue','timer-custom','timer-active','unbind','long-text']) {
        await show(scene); await layout(scene, theme, width, height);
        if (['onboarding','scanner-paused','timer-custom','netease-volume','netease-queue'].includes(scene)) await page.screenshot({path: resolve(output, `${scene}-${theme}-${width}x${height}.png`), fullPage:true});
      }
    }
  }
  // Exercise real listeners and verify that updates do not replace edited controls.
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await show('onboarding'); await page.click('.flow-actions .btn'); await page.click('.btn-secondary');
  await show('manual'); await page.type('.code-input', 'abcd efgh'); await page.click('.flow-actions .btn');
  await show('scanner-paused'); await page.click('.scanner-overlay button');
  await page.waitForFunction(() => document.querySelector('.scanner-frame')?.dataset.state === 'active');
  await page.click('.back-btn');
  await show('timer-custom');
  const stable = await page.evaluate(() => {
    const input = document.querySelector('.timer-form input'); input.value = '37'; input.focus();
    window.updateFixture({error:'界面测试提示'});
    return input === document.activeElement && input.value === '37';
  });
  assert.equal(stable, true, 'state updates preserve timer focus/value');
  assert.deepEqual(await page.evaluate(() => window.actions), ['scan','manual','bind:ABCDEFGH','back']);
  await show('long-text');
  await page.tap('.device-control');
  assert.equal(await page.$eval('.connection-sheet[open] h2', el => el.textContent), '一台拥有非常非常长名称的隔离测试电脑');
  await page.tap('.footer .link-btn');
  assert.ok(await page.$('.unbind-confirm .danger'));
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  assert.equal(await page.$('.connection-sheet[open]'), null);
  await page.tap('.device-control');
  assert.equal(await page.$('.unbind-confirm'), null, 'confirmation cannot survive hiding the player');
  await page.tap('.footer .link-btn');
  await page.tap('.unbind-confirm button:last-child');
  assert.equal(await page.$('.unbind-confirm'), null);
  assert.ok(!await page.evaluate(() => window.actions.includes('unbind')));
  await page.tap('.footer .link-btn');
  await page.tap('.unbind-confirm .danger');
  assert.equal(await page.evaluate(() => window.actions.filter(a => a === 'unbind').length), 1);
  await page.evaluate(() => window.updateFixture({error:'解绑尚未确认，请连接后重试'}));
  assert.equal(await page.$('.connection-sheet[open]'), null);
  assert.equal(await page.$eval('.toast[data-kind="error"]', el => el.innerText), '解绑尚未确认，请连接后重试');
  await page.setViewport({width:320,height:568,isMobile:true,hasTouch:true});
  await show('netease-queue');
  await page.tap('.sleep-icon');
  assert.ok(await page.$eval('.timer', el => !el.hidden && el.getBoundingClientRect().bottom <= innerHeight + 1));
  await page.tap('.sleep-icon');
  assert.ok(await page.$eval('.timer', el => el.hidden));
  assert.ok(await page.$('.player-source.is-playing'));
  await page.evaluate(() => window.updateFixture({playback:{...window.playbackFixture,status:'paused'}}));
  assert.equal(await page.$('.player-source.is-playing'), null);
  await page.evaluate(() => window.updateFixture({link:'reconnecting'}));
  assert.ok(await page.$eval('.player-source', el => !el.checkVisibility()));
  assert.ok(await page.$eval('.ctrl-primary', el => el.disabled));
  assert.equal(await page.$('.queue-open'), null);
  await show('manual'); await page.focus('.code-input');
  await page.setViewport({width:390,height:440,isMobile:true,hasTouch:true});
  await layout('manual-keyboard-height', 'light', 390, 440);
  await page.screenshot({path:resolve(output,'manual-keyboard-height.png'),fullPage:true});
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-top','47px');
    document.documentElement.style.setProperty('--safe-bottom','34px');
  });
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await show('onboarding'); await layout('safe-area-injected','light',390,844);
  assert.ok(await page.$eval('.screen', n => parseFloat(getComputedStyle(n).paddingTop) >= 47));
  await page.screenshot({path:resolve(output,'onboarding-safe-area.png'),fullPage:true});
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  await show('netease-queue'); await layout('netease-queue','light',390,844,34);
  assert.equal(await page.$eval('.playing-bars i', n => getComputedStyle(n).animationName), 'none');
  await page.screenshot({path:resolve(output,'player-safe-area.png'),fullPage:true});
  await show('loading');
  assert.ok(await page.$eval('.spinner', n => parseFloat(getComputedStyle(n).animationDuration) < .01));
  assert.deepEqual(errors, []);
  await writeFile(resolve(output,'results.json'),JSON.stringify({fixtureOnly:true, browser:await browser.version(), checks:results.length, results, errors},null,2));
  console.log(`PASS: ${results.length} local theme/viewport/state layouts, interactions, stable focus, safe-area padding and reduced motion. Screenshots: ${output}`);
} finally { await browser?.close(); server.close(); }
