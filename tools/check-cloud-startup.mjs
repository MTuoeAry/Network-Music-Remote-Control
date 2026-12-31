/** Exercise the actual cloud bundle against local fixtures. No network or real session data. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import puppeteer from 'puppeteer-core';

const dir = resolve(process.argv[2] || 'apps/web/dist-cloud');
const html = await readFile(resolve(dir, 'index.html'));
const origin = 'http://127.0.0.1:48191';
const browser = await puppeteer.launch({
  executablePath: process.env.NMRC_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, args: ['--disable-gpu','--mute-audio','--disable-background-networking'],
});
const baseline = process.argv.includes('--before');
const old = 'legacy-cloud-startup-test-fixture';
async function check(label, {legacy=false, transient=false, pair=false, marker=false}={}) {
  const ctx = await browser.createBrowserContext();
  try {
    const page = await ctx.newPage();
    const requests = [], errors = [];
    page.setDefaultTimeout(9000);
    await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    await page.evaluateOnNewDocument(token => {
      if (token) localStorage.setItem('nmrc.bindingToken',token);
      Object.defineProperty(navigator,'serviceWorker',{value:{register:async()=>{}}});
    },legacy ? old : marker ? '@cookie' : '');
    page.on('pageerror', error=>errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', async req=>{
      const url = new URL(req.url());
      const path = url.pathname;
      if (url.origin!==origin) return req.abort();
      if (path==='/') return req.respond({contentType:'text/html; charset=utf-8',body:html});
      if (/^\/assets\/[\w.-]+\.(js|css)$/.test(path)) return req.respond({
        contentType:path.endsWith('js')?'text/javascript':'text/css',body:await readFile(resolve(dir,'.'+path)),
      });
      if (!path.startsWith('/api/')) return req.respond({status:204});
      requests.push(req.method()+' '+path);
      const json = (status,error)=>req.respond({status,contentType:'application/json',body:JSON.stringify({error})});
      if (path==='/api/pair') return json(400,'INVALID_PAIR_CODE');
      if (path!=='/api/session') return req.abort();
      if (transient && requests.length===1) return json(503,'RELAY_UNAVAILABLE');
      if (req.method()==='POST') return json(403,'MIGRATION_DISABLED');
      return json(401,'INVALID_TOKEN');
    });
    await page.goto(origin+(pair?'/?pair=248631':''),{waitUntil:'domcontentloaded'});
    const stuck = baseline && (legacy||transient);
    const expected = ['GET /api/session'];
    if (transient) expected.push('GET /api/session');
    if (legacy) expected.push('POST /api/session');
    if (pair&&!stuck) expected.push('POST /api/pair');
    await page.waitForFunction(count=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/api/')).length>=count,{},expected.length);
    await new Promise(done=>setTimeout(done,250));
    const text = await page.$eval('#app',el=>el.innerText);
    assert.deepEqual(errors,[]);
    assert.deepEqual(requests,expected);
    if (stuck) assert.match(text,/正在恢复连接/);
    else {
      assert.doesNotMatch(text,/正在恢复连接/);
      if (!pair) {
        assert.match(text,/扫码绑定/);
        await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.includes('输入绑定码')).click());
      }
      await page.waitForSelector('input[aria-label="绑定码"]');
    }
    console.log('PASS', label, stuck ? 'reproduced stuck recovery' : 'pairing reachable');
  } finally { await ctx.close(); }
}
try {
  await check('ordinary unauthorized');
  await check('network recovers without valid session',{transient:true});
  await check('legacy migration closed',{legacy:true});
  await check('fresh QR still submitted once',{legacy:true,pair:true});
  await check('expired session marker',{marker:true});
} finally { await browser.close(); }
