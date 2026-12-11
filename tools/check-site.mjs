/** Local website regression and optional axe audit. Never visits the real PWA. */
import assert from 'node:assert/strict';
import {mkdir, writeFile, access} from 'node:fs/promises';
import {resolve} from 'node:path';
import puppeteer from 'puppeteer-core';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:4321');
assert.ok(['127.0.0.1','localhost','[::1]'].includes(base.hostname), 'Use the isolated local website preview');
const output = resolve(process.argv[3] ?? 'doc/evidence/site-20261212');
const axePath = resolve(process.env.SITE_AXE_PATH ?? '.temp/site-audit/node_modules/axe-core/axe.min.js');
await access(axePath); // Optional dev tool installed outside the website's dependency tree.
await mkdir(output,{recursive:true});
const browser = await puppeteer.launch({executablePath:process.env.NMRC_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',headless:true});
const audits=[], resources=[], errors=[], external=[], badResponses=[];
const pause = ms => new Promise(r=>setTimeout(r,ms));
try {
 const page=await browser.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{ if (/^https?:/.test(r.url()) && new URL(r.url()).origin!==base.origin) external.push(r.url()); });
 page.on('response',r=>{if(r.status()>=400)badResponses.push({url:r.url(),status:r.status()});});
 async function visit(path,width=1440,height=900) {
  await page.setViewport({width,height,isMobile:width<640,hasTouch:width<640,deviceScaleFactor:1});
  await page.goto(new URL(path,base).href,{waitUntil:'networkidle0'});
  await page.addStyleTag({content:'.reveal{opacity:1!important;transform:none!important;transition:none!important}html{scroll-behavior:auto!important}'});
 }
 async function audit(label) {
  if(!await page.evaluate(()=>!!window.axe)) await page.addScriptTag({path:axePath});
  const result=await page.evaluate(()=>axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}));
  const record={label,engine:result.testEngine,violations:result.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})),incomplete:result.incomplete.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)}))};
  audits.push(record);console.log(label,record.violations.map(v=>`${v.id}:${v.nodes.length}`).join(',') || 'no automatic violations');
 }
 for(const width of [1440,390]) for(const path of ['/','/download','/guide','/changelog','/privacy']) {
  await visit(path,width);
  resources.push({path,width,...await page.evaluate(()=>({
    transferredBytes:performance.getEntriesByType('resource').reduce((n,r)=>n+r.transferSize,0),
    requests:performance.getEntriesByType('resource').map(r=>({path:new URL(r.name).pathname,bytes:r.encodedBodySize})),
    domNodes:document.querySelectorAll('*').length,
  }))});
  await audit(`${path}@${width}`);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'horizontal overflow');
  assert.equal(await page.$$eval('h1',nodes=>nodes.length),1);
  assert.equal(await page.$('link[rel=canonical]'),null,'unconfirmed website domain must not emit a canonical');
  assert.equal(await page.$eval('meta[name=robots]',n=>n.content),'noindex, follow');
  const broken=await page.evaluate(async()=>{
    const links=[...document.querySelectorAll('a[href]')].map(a=>new URL(a.href)).filter(u=>u.origin===location.origin);
    const broken=[];
    for(const href of [...new Set(links.map(u=>u.href))]) {
      const url=new URL(href); const response=await fetch(url.pathname);
      if(!response.ok){broken.push(href);continue;}
      if(url.hash){const doc=new DOMParser().parseFromString(await response.text(),'text/html');if(!doc.getElementById(decodeURIComponent(url.hash.slice(1))))broken.push(href);}
    }return broken;
  });assert.deepEqual(broken,[],'internal links and fragments must exist');
  if(path==='/' || (width===390 && path==='/download')) await page.screenshot({path:resolve(output,`${path==='/'?'home':'download'}-${width}.png`),fullPage:path!=='/'});
 }
 await visit('/');
 // Keyboard tabs must select the same content as pointer actions.
 await page.focus('[data-stage-view=player]'); await page.keyboard.press('ArrowRight');
 assert.equal(await page.$eval('[data-stage-view=pair]',n=>n.getAttribute('aria-selected')),'true');
 assert.equal(await page.$eval('[data-win-view=pair]',n=>n.hidden),false);
 await page.keyboard.press('Home');
 assert.equal(await page.$eval('[data-win-view=player]',n=>n.hidden),false);
 const tabs=await page.$$('[data-scenario]');await tabs[0].focus();await page.keyboard.press('End');
 assert.equal(await page.$eval('[data-scenarios] button:last-child',n=>n.getAttribute('aria-selected')),'true');
 assert.equal(await page.$$eval('[data-scenarios] [tabindex="0"]',n=>n.length),1);
 const oldTitle=await page.$eval('[data-phone-title]',n=>n.textContent);
 await page.click('[data-phone-next]');await page.waitForFunction(old=>document.querySelector('[data-phone-title]').textContent!==old,{},oldTitle);
 assert.equal(await page.$eval('[data-phone-title]',n=>n.textContent),await page.$eval('[data-win-title]',n=>n.textContent));
 await page.click('[data-phone-play]');await page.waitForFunction(()=>document.querySelector('[data-win-status]').textContent==='已暂停');
 await page.click('[data-phone-mute]');await page.waitForFunction(()=>document.querySelector('[data-win-vol-text]').textContent==='已静音');
 await page.$eval('[data-phone-volume]',n=>{n.value='30';n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));});
 await page.waitForFunction(()=>document.querySelector('[data-win-vol-text]').textContent==='30%');
 await page.click('[data-console-min="15"]');await page.waitForFunction(()=>document.querySelector('[data-phone-timer-text]').textContent.startsWith('15:'));
 await page.click('[data-timer-extend]');await page.waitForFunction(()=>document.querySelector('[data-phone-timer-text]').textContent.startsWith('25:') || document.querySelector('[data-phone-timer-text]').textContent.startsWith('24:5'));
 await page.click('[data-timer-cancel]');await page.waitForFunction(()=>document.querySelector('[data-win-timer]').textContent==='未开启');
 await page.click('[data-console-custom]');
 await page.$eval('[data-console-input]',n=>n.value='0');await page.$eval('[data-console-form]',n=>n.requestSubmit());
 assert.ok(await page.$eval('[data-console-error]',n=>n.textContent.includes('整数')));
 await page.$eval('[data-console-input]',n=>n.value='37');await page.$eval('[data-console-form]',n=>n.requestSubmit());
 assert.equal(await page.$eval('[data-console-custom]',n=>n.getAttribute('aria-expanded')),'false');
 assert.equal(await page.evaluate(()=>document.activeElement===document.querySelector('[data-console-custom]')),true);
 await audit('interactive timer and scenario states');
 await visit('/',390,844);await page.click('#menuBtn');
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),false);
 await audit('expanded mobile navigation');
 await page.screenshot({path:resolve(output,'mobile-menu.png')});
 await page.keyboard.press('Escape');
 assert.equal(await page.evaluate(()=>document.activeElement.id),'menuBtn');
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),true);
 await page.click('#menuBtn');await page.focus('.mobile-drawer-actions a:last-child');await page.keyboard.press('Tab');
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),true,'leaving disclosure by keyboard should close it');
 await page.click('#menuBtn');await page.click('.hero-title');
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),true);
 await visit('/',320,568);
 assert.equal(await page.$eval('.header-inner .brand-name',n=>n.getBoundingClientRect().height<30),true,'brand must stay on one line');
 assert.equal(await page.evaluate(()=>document.querySelector('.header-inner .brand').getBoundingClientRect().right <= document.querySelector('.mobile-header-right').getBoundingClientRect().left),true,'header actions must not overlap brand');
 await page.screenshot({path:resolve(output,'home-320.png')});
 await visit('/',844,390);await page.click('#menuBtn');
 assert.ok(await page.$eval('#mobileDrawer',n=>n.clientHeight<=innerHeight-64));
 await page.setViewport({width:1440,height:900});await pause(80);
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),true);
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await visit('/');
 assert.equal(await page.$eval('html',n=>getComputedStyle(n).scrollBehavior),'auto');
 // A failed JS bundle must leave the static page and all content readable.
 await page.setRequestInterception(true);
 page.on('request',r=>r.resourceType()==='script'?r.abort():r.continue());
 await page.goto(base.href,{waitUntil:'networkidle0'});
 assert.equal(await page.$eval('html',n=>n.classList.contains('js-ready')),false);
 assert.equal(await page.$$eval('.reveal',nodes=>nodes.every(n=>getComputedStyle(n).opacity==='1')),true);
 assert.equal(external.length,0,'website resources must stay local');
 assert.deepEqual(errors,[]);assert.deepEqual(badResponses,[]);
 const summary={checkedAt:new Date().toISOString(),browser:await browser.version(),audits,resources,scriptErrors:errors,externalRequests:external,badResponses,interactionChecks:'tabs, playback, volume, timer, navigation, narrow header, reduced motion, blocked scripts, links'};
 await writeFile(resolve(output,'checks.json'),JSON.stringify(summary,null,2));
 const violations=audits.reduce((n,a)=>n+a.violations.length,0);
 assert.equal(violations,0,'See checks.json for actionable automatic accessibility findings');
 console.log('PASS: local website regression and accessibility checks');
} finally {await browser.close();}
