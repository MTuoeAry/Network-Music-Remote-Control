/** Real browser, real recovery modules, isolated synthetic HTTP auth responses. No live credentials. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';

const directory = resolve('.temp/cloud-auth-recovery');
await mkdir(directory, { recursive: true });
const entry = resolve(directory, 'entry.ts');
await writeFile(entry, `import {restoreCloudSession} from '../../apps/web/src/cloud-session';
import {enableCloudStorage} from '../../apps/web/src/storage';
enableCloudStorage(); (globalThis as any).restoreFixture = () => restoreCloudSession(location.origin);`);
const script = (await build({ entryPoints: [entry], bundle: true, write: false, format: 'iife', platform: 'browser' })).outputFiles[0].text;
const valid = 'cloud-migration-valid-fixture-token';
const revoked = 'cloud-migration-revoked-fixture-token';
let mode = 'normal', rejected = 0;
const server = createServer(async (req, res) => {
  if (req.url === '/module.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(script); return; }
  if (req.url !== '/api/session') { res.end('<!doctype html><script src="/module.js"></script>'); return; }
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  let allowed = req.headers.cookie?.includes('fixture_cloud=' + valid);
  if (mode === 'unavailable') { res.statusCode = 503; res.end('{"message":"fixture unavailable"}'); return; }
  if (req.method === 'POST' && ['closed', 'origin-denied'].includes(mode)) {
    res.statusCode = 403;
    res.end(JSON.stringify({ error: mode === 'closed' ? 'MIGRATION_DISABLED' : 'ORIGIN_DENIED' }));
    return;
  }
  if (req.method === 'POST') {
    let body = ''; for await (const part of req) body += part;
    allowed = mode !== 'revoked' && JSON.parse(body).bindingToken === valid;
    if (!allowed) rejected++;
    if (allowed && mode !== 'blocked-cookie') res.setHeader('Set-Cookie', `fixture_cloud=${valid}; Path=/; HttpOnly; SameSite=Strict`);
  }
  res.statusCode = allowed ? 200 : 401;
  res.end(JSON.stringify(allowed ? { deviceName: '隔离授权恢复测试' } : { message: 'fixture unauthorized' }));
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await puppeteer.launch({ executablePath: process.env.NMRC_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', headless: true, args: ['--disable-gpu','--mute-audio','--disable-background-networking'] });
let checks = 0;
async function scenario(name, setup, verify, nextMode = 'normal') {
  mode = nextMode; rejected = 0;
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage(); await page.goto(origin); await page.waitForFunction(() => !!globalThis.restoreFixture);
    await page.evaluate(setup, { valid, revoked });
    const result = await page.evaluate(async () => {
      let ok, error; try { ok = await globalThis.restoreFixture(); } catch (e) { error = e.message; }
      return { ok, error, token: localStorage.getItem('nmrc.bindingToken'), fragment: location.hash, cookies: document.cookie };
    });
    verify(result); console.log('PASS: ' + name); checks++;
  } finally { await context.close(); }
}
try {
  await scenario('legacy local storage exchanges into a read-back verified HttpOnly session', ({valid}) => localStorage.setItem('nmrc.bindingToken', valid), r => {
    assert.equal(r.ok, true); assert.equal(r.token, '@cookie'); assert.ok(!r.cookies.includes('fixture_cloud'));
  });
  await scenario('a cloud marker cannot hide the home-screen recovery fragment', ({valid}) => {
    localStorage.setItem('nmrc.bindingToken', '@cookie'); location.hash = 'access=' + valid;
  }, r => { assert.equal(r.ok, true); assert.equal(r.fragment, ''); });
  await scenario('a revoked home-screen token does not discard a still-valid legacy cookie', ({valid,revoked}) => {
    location.hash = 'access=' + revoked; document.cookie = 'nmrc_binding=' + valid + '; Path=/';
  }, r => { assert.equal(r.ok, true); assert.equal(rejected, 1); });
  await scenario('a browser that does not retain the cookie keeps the original recovery data', ({valid}) => {
    localStorage.setItem('nmrc.bindingToken', valid); location.hash = 'access=' + valid;
  }, r => { assert.ok(r.error); assert.equal(r.token, valid); assert.ok(r.fragment.includes(valid)); }, 'blocked-cookie');
  await scenario('closed migration returns to pairing and retires stale local hints', ({valid}) => {
    localStorage.setItem('nmrc.bindingToken', valid); location.hash = 'access=' + valid;
    document.cookie = 'nmrc_binding=' + valid + '; Path=/';
  }, r => {
    assert.equal(r.ok, false); assert.equal(r.token, null); assert.equal(r.fragment, '');
    assert.ok(!r.cookies.includes('nmrc_binding='));
  }, 'closed');
  await scenario('unrelated 403 preserves recovery data', ({valid}) => {
    localStorage.setItem('nmrc.bindingToken', valid); location.hash = 'access=' + valid;
  }, r => { assert.ok(r.error); assert.equal(r.token, valid); assert.ok(r.fragment.includes(valid)); }, 'origin-denied');
  await scenario('temporary service failure cannot erase credentials', ({valid}) => localStorage.setItem('nmrc.bindingToken', valid), r => {
    assert.ok(r.error); assert.equal(r.token, valid);
  }, 'unavailable');
  await scenario('all rejected credentials return to pairing without resurrecting a binding', ({revoked}) => {
    localStorage.setItem('nmrc.bindingToken', revoked); location.hash = 'access=' + revoked;
  }, r => { assert.equal(r.ok, false); assert.equal(r.token, null); assert.equal(r.fragment, ''); }, 'revoked');
  console.log(`${checks} isolated browser recovery checks passed.`);
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
