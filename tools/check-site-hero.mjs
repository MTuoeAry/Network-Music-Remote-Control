/** Isolated site preview. No real remote, clipboard or audio. */
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import puppeteer from 'puppeteer-core';

const production = Boolean(process.argv[2]);
const target = new URL(process.argv[2] || 'http://127.0.0.1:4399');
assert.ok(target.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(target.hostname));
const base = target.origin;
const out = resolve(production ? '.temp/site-production' : '.temp/hero');
await mkdir(out, { recursive: true });
const html = await (await fetch(base)).text();
assert.equal(html, await readFile(production ? 'site/dist/index.html' : 'site/preview/dist/index.html', 'utf8'));
if (production) {
  for (const path of ['/','/download','/guide','/privacy','/changelog']) {
    const content = await readFile('site/dist' + (path==='/'?'':path) + '/index.html','utf8');
    assert.ok(content.includes('rel="canonical" href="https://orangestar.asia'+path+'"'));
    assert.ok(content.includes('property="og:url" content="https://orangestar.asia'+path+'"'));
    assert.doesNotMatch(content,/noindex|127\.0\.0\.1|localhost/);
  }
  assert.match(await readFile('site/dist/404.html','utf8'),/noindex/);
  assert.equal(await readFile('site/dist/_headers','utf8'),await readFile('site/public/_headers','utf8'));
}
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.NMRC_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  args: ['--disable-gpu','--mute-audio','--disable-background-networking','--disable-features=CalculateNativeWinOcclusion'],
});
const errors = [], layouts = [], audits = [];
try {
  const page = await browser.newPage();
  await page.emulateFocusedPage(true);
  await page.setRequestInterception(true);
  page.on('request', request => {
    if (new URL(request.url()).origin === base) request.continue();
    else { errors.push(request.url()); request.abort(); }
  });
  page.on('pageerror', err => errors.push(err.message));
  page.on('response', res => { if (!res.ok() && res.status() !== 304) errors.push([res.url(),res.status()]); });
  page.setDefaultTimeout(6500);
  const shot = name => page.screenshot({path:resolve(out,name+'.png')});
  const wait = ms => new Promise(r=>setTimeout(r,ms));
  const theme = id => page.waitForFunction(name=>document.body.dataset.theme===name &&
    document.querySelector('.art img.current').dataset.id===name &&
    document.querySelector('.landscape.current').src.endsWith('/'+name+'.webp') &&
    document.querySelector('.meta h2').textContent===document.querySelector('.art img.current').dataset.song,{},id);
  async function view(width,height) {
    if (page.url().startsWith(base)) await page.evaluate(()=>sessionStorage.clear());
    await page.setViewport({width,height,isMobile:width<=720,hasTouch:width<=720,deviceScaleFactor:1});
    await page.goto(base,{waitUntil:'load'});
    await page.waitForSelector('.hero.ready');
    await wait(1350);
    const layout = await page.evaluate(()=>{
      const box=s=>document.querySelector(s).getBoundingClientRect();
      const controls=['.play','.next','.prev','.mute','.volume input','.remote','.download','.motion'];
      const misses=controls.filter(s=>{
        const el=document.querySelector(s),r=box(s);
        return r.bottom<innerHeight && !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      });
      return {width:innerWidth,overflow:document.documentElement.scrollWidth>innerWidth,
        titleLines:Math.round(box('h1').height/parseFloat(getComputedStyle(document.querySelector('h1')).lineHeight)),
        next:Math.round(box('.next').bottom),volume:Math.round(box('.volume').bottom),
        gap:Math.round(box('.indicator').top-box('.volume input').bottom), misses,
        hero:Math.round(box('.hero').bottom), assets:[...document.images].every(i=>i.complete&&i.naturalWidth>0)};
    });
    layouts.push(layout);console.log(JSON.stringify(layout));
    await shot('coast-'+width);
  }
  async function audit(width) {
    if (!process.env.SITE_AXE_PATH) return;
    if (!(await page.evaluate(()=>Boolean(window.axe)))) await page.addScriptTag({path:process.env.SITE_AXE_PATH});
    const violations=await page.evaluate(async()=> (await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}})).violations.map(v=>[v.id,v.nodes.map(n=>[n.target,n.failureSummary])]));
    audits.push({width,violations});
    console.log('axe',width,violations.map(v=>v[0]));
  }
  async function workflow(width) {
    await page.evaluate(()=>document.getElementById('workflow').scrollIntoView({behavior:'instant'}));
    await wait(450);
    const ok = await page.evaluate(()=>{
      const box = s => document.querySelector(s).getBoundingClientRect();
      return box('#how').top >= box('header').bottom - 1 && box('.pocket').right <= innerWidth
        && box('.sky').top <= 0 && box('.sky').bottom >= innerHeight
        && getComputedStyle(document.querySelector('.sky')).position === 'fixed'
        && getComputedStyle(document.querySelector('header')).backgroundColor.startsWith('rgb(')
        && document.documentElement.scrollWidth <= innerWidth;
    });
    assert.ok(ok, 'workflow layout ' + width);
    await shot('flow-'+width);
    for (const i of [2,3]) {
      const selector = '#workflow li:nth-child('+i+') button';
      if (width<=720) await page.tap(selector);
      else { await page.focus(selector); await page.keyboard.press('Enter'); }
      await page.waitForSelector(selector+'[aria-pressed="true"]',{timeout:1600});
      assert.equal(await page.$eval('.lesson-actions a:not([hidden])', a=>a.getAttribute('href')), i===2?'/guide#pair':'/guide#control');
      if ([390,1521].includes(width)) {
        await wait(720);
        await shot('step'+i+'-'+width);
      }
    }
    const previous = await page.$eval('.meta h2', n=>n.textContent);
    await page.click('.try-song');
    await page.waitForFunction(old=>document.querySelector('.meta h2').textContent!==old,{},previous);
    assert.ok(await page.evaluate(()=>[...document.querySelectorAll('.lesson-song')].every(n=>n.textContent===document.querySelector('.meta h2').textContent)
      && [...document.querySelectorAll('.lesson-cover')].every(n=>n.src===document.querySelector('.art img.current').src)));
  }
  async function innerPages(width) {
    const chosen = await page.evaluate(()=>document.body.dataset.theme);
    for (const path of ['/guide#pair','/guide#control','/download','/privacy','/changelog']) {
      await page.goto(base+path,{waitUntil:'load'});
      await page.waitForFunction(id=>document.body.dataset.theme===id,{},chosen);
      assert.ok(await page.evaluate(()=>document.body.classList.contains('inner-page') &&
        document.documentElement.scrollWidth<=innerWidth && document.querySelector('main h1') &&
        document.querySelector('.landscape.current').naturalWidth>0), path);
      if (path.includes('#')) {
        assert.ok(await page.evaluate(()=>{
          const answer=document.querySelector(location.hash);
          return answer.open && answer.getBoundingClientRect().top>=document.querySelector('header').getBoundingClientRect().bottom-1;
        }),path);
      }
      if (path==='/download') {
        assert.ok(await page.$eval('.download-primary',a=>a.href.startsWith('https://')));
        await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw Error('denied');}}}));
        await page.click('#copy-page');
        assert.ok(await page.$eval('#share-link',a=>!a.hidden && a.origin===location.origin));
      }
      if (path!=='/guide#control') {
        await audit(width+path);
        if (['/download','/guide#pair'].includes(path)) {
          await wait(920);
          await shot(path.slice(1).split('#')[0]+'-'+width);
        }
      }
    }
    await page.goto(base+'/#workflow',{waitUntil:'load'});
    await theme(chosen);
  }
  await view(1440,900);
  await audit(1440);
  for (const id of ['sunset','night','forest','coast']) {
    await page.click('.next'); await theme(id); await wait(1080);
    if (id!=='coast') await shot(id);
  }
  await page.click('.prev'); await theme('forest');
  await page.click('.thumbs button:first-child'); await theme('coast');
  await page.evaluate(()=>{for(let i=0;i<11;i++)document.querySelector('.next').click()});
  await theme('forest');await wait(950);
  assert.ok(await page.evaluate(()=>[...document.querySelectorAll('.landscape')].every((img,i)=>getComputedStyle(img).opacity===(i===3?'1':'0'))));
  await page.click('.play');
  assert.equal(await page.$eval('.play',el=>el.getAttribute('aria-label')),'播放');
  await page.click('.play');
  await page.focus('.volume input'); await page.keyboard.press('ArrowLeft');
  assert.equal(await page.$eval('output',el=>el.value),'63%');
  await page.click('.mute');assert.equal(await page.$eval('output',el=>el.value),'0%');
  await page.click('.mute');assert.equal(await page.$eval('output',el=>el.value),'63%');
  await page.click('.motion');
  assert.equal(await page.evaluate(()=>document.querySelector('.hero').getAnimations({subtree:true}).filter(a=>a.playState==='running').length),0);
  await page.click('.down');
  await page.waitForFunction(()=>document.querySelector('#how').getBoundingClientRect().top<innerHeight && scrollY>50);
  await wait(800);await shot('steps');
  await workflow(1440);
  await theme('coast');
  await audit('steps');
  await page.goto(base+'/guide',{waitUntil:'load'});
  assert.ok(await page.evaluate(()=>document.body.classList.contains('still')));
  for(const [w,h] of [[390,844],[320,568],[768,1024],[1280,720],[1521,703]]){
    await view(w,h);if(w===390){
      await audit(w);await page.tap('.next');await theme('sunset');
      const {x,y}=await page.$eval('.art',el=>{const r=el.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}});
      await page.touchscreen.touchStart(x+38,y);
      await page.touchscreen.touchMove(x-38,y);
      await page.touchscreen.touchEnd();
      await theme('night');
      // 从横滑封面转为竖向滚动，保留原生触摸事件和惯性取消过程。
      await page.touchscreen.touchStart(170,700);
      for (const row of [620,510,350,260,110]) {
        await wait(30);
        await page.touchscreen.touchMove(170,row);
      }
      await wait(150);
      await page.touchscreen.touchEnd();
      await page.waitForFunction(()=>scrollY>200);
      await theme('night');
    }
    if (w===1521) {
      await page.mouse.move(300,500);
      for (let i=0; i<8; i++) await page.mouse.wheel({deltaY:100});
      await page.waitForFunction(()=>document.querySelector('#how').getBoundingClientRect().top<innerHeight/2);
      await theme('coast');
    }
    await workflow(w);
    if ([390,1521].includes(w)) await innerPages(w);
  }
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  await wait(320);
  assert.equal(await page.evaluate(()=>document.querySelector('.hero').getAnimations({subtree:true}).filter(a=>a.playState==='running').length),0);
  const broken=await page.evaluate(async()=>{
    const links=[...document.links].filter(a=>a.origin===location.origin);
    const bad=[];
    for(const a of links){
      const res=await fetch(a.pathname);
      if(!res.ok||a.hash&&!new DOMParser().parseFromString(await res.text(),'text/html').getElementById(a.hash.slice(1)))bad.push(a.href);
    }
    return bad;
  });
  assert.deepEqual(broken,[]);
  assert.equal(await page.evaluate(()=>document.getAnimations().filter(a=>a.playState==='running').length),0);
  await page.setJavaScriptEnabled(false);await page.goto(base,{waitUntil:'load'});
  assert.equal(await page.$eval('.play',b=>b.disabled),true);
  assert.equal(await page.$eval('.picker',el=>getComputedStyle(el).visibility),'hidden');
  assert.equal(await page.$$eval('.lesson-actions a',links=>links.filter(a=>a.offsetWidth).length),3);
  assert.deepEqual(errors,[]);
  assert.ok(layouts.every(x=>x.assets&&!x.overflow&&!x.misses.length&&x.gap>=0));
  assert.ok(audits.every(x=>!x.violations.length));
  console.log('PASS scene and workflow preview');
} finally {
  await writeFile(resolve(out,'checks.json'), JSON.stringify({errors,layouts,audits},null,2));
  await browser.close();
}
