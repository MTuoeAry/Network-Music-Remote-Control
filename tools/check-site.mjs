/** Local website regression and optional axe audit. Never visits the real PWA. */
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile, access} from 'node:fs/promises';
import {resolve} from 'node:path';
import puppeteer from 'puppeteer-core';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:4321');
assert.ok(['127.0.0.1','localhost','[::1]'].includes(base.hostname), 'Use the isolated local website preview');
const output = resolve(process.argv[3] ?? '.temp/site-check');
const expectedSiteOrigin = process.env.SITE_URL ? new URL(process.env.SITE_URL).origin : null;
const axePath = resolve(process.env.SITE_AXE_PATH ?? '.temp/site-audit/node_modules/axe-core/axe.min.js');
await access(axePath); // Optional dev tool installed outside the website's dependency tree.
await mkdir(output,{recursive:true});
const browser = await puppeteer.launch({executablePath:process.env.NMRC_BROWSER ?? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',headless:true});
const audits=[], resources=[], layouts=[], controlChecks=[], coverChecks=[], captionChecks=[], buildChecks=[], errors=[], external=[], badResponses=[];
let fallbackChecks=null;
const pause = ms => new Promise(r=>setTimeout(r,ms));
async function saveResults(regressionError=null) {
 const summary={checkedAt:new Date().toISOString(),browser:await browser.version(),audits,resources,layouts,controlChecks,coverChecks,captionChecks,buildChecks,
  scriptErrors:errors,externalRequests:external,badResponses,regressionError,fallbackChecks,
  interactionChecks:'vinyl and sleep timer, playback, track and cover synchronization, system volume, control hit targets, caption clearance, navigation, narrow and tablet layouts, reduced motion, blocked scripts, links'};
 await writeFile(resolve(output,'checks.json'),JSON.stringify(summary,null,2));
}
try {
 const page=await browser.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 page.on('request',r=>{ if (/^https?:/.test(r.url()) && new URL(r.url()).origin!==base.origin) external.push(r.url()); });
 page.on('response',r=>{if(r.status()>=400)badResponses.push({url:r.url(),status:r.status()});});
 async function visit(path,width=1440,height=900) {
  await page.setViewport({width,height,isMobile:width<640,hasTouch:width<640,deviceScaleFactor:1});
  await page.goto(new URL(path,base).href,{waitUntil:'networkidle0'});
  if(path==='/') {
    const built=await readFile(resolve('site/dist/index.html'),'utf8');
    const served=await(await fetch(new URL('/',base))).text();
    assert.equal(served,built,'preview entry must equal the latest local build');
    const modules=await page.evaluate(html=>{
      const snapshot=doc=>[...doc.querySelectorAll('script[type="module"]')].map(n=>({src:n.getAttribute('src'),code:n.textContent}));
      return {actual:snapshot(document),expected:snapshot(new DOMParser().parseFromString(html,'text/html'))};
    },built);
    assert.deepEqual(modules.actual,modules.expected,'headless page must contain the latest built modules, including inline JS');
    buildChecks.push({width,height,entryBytesMatch:true,moduleCount:modules.actual.length,inlineModules:modules.actual.filter(n=>!n.src).length});
  }
  await page.addStyleTag({content:'.reveal{opacity:1!important;transform:none!important;transition:none!important}html{scroll-behavior:auto!important}'});
 }
 async function audit(label) {
  if(!await page.evaluate(()=>!!window.axe)) await page.addScriptTag({path:axePath});
  const result=await page.evaluate(()=>axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']}}));
  const record={label,engine:result.testEngine,violations:result.violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})),incomplete:result.incomplete.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)}))};
  audits.push(record);console.log(label,record.violations.map(v=>`${v.id}:${v.nodes.length}`).join(',') || 'no automatic violations');
 }
 async function layout(label) {
  const result=await page.evaluate(()=>({viewportWidth:innerWidth,viewportHeight:innerHeight,pageWidth:document.documentElement.scrollWidth,pageHeight:document.documentElement.scrollHeight}));
  layouts.push({label,...result});
  assert.ok(result.pageWidth<=result.viewportWidth,`${label}: horizontal overflow`);
 }
 async function checkHomeStructure() {
  const result=await page.evaluate(()=>{
    const main=document.querySelector('main');
    return {sections:[...main.children].filter(n=>n.tagName==='SECTION').map(n=>n.id),features:main.querySelectorAll('.home-feature').length,
      steps:main.querySelectorAll('.home-step').length,removedDemos:main.querySelectorAll('[data-timer-console],[data-scenarios]').length,
      footerOutsideMain:!!document.querySelector('footer')&&!main.querySelector('footer')};
  });
  assert.equal(result.sections.length,3,'only hero, features and workflow belong in the home main');
  assert.deepEqual(result.sections.slice(1),['features','workflow']);
  assert.equal(result.features,1,'only the interactive sleep example follows the hero');assert.equal(result.steps,3);assert.equal(result.removedDemos,0);assert.equal(result.footerOutsideMain,true);
 }
 async function checkCoverSync(label) {
  await page.waitForFunction(()=>{
    const phone=document.querySelector('[data-phone-cover]'),desktop=document.querySelector('[data-win-cover]');
    return [phone,desktop].every(n=>n instanceof HTMLImageElement&&n.complete&&n.naturalWidth>0)&&phone.currentSrc===desktop.currentSrc;
  });
  const result=await page.evaluate(()=>({phoneTitle:document.querySelector('[data-phone-title]').textContent,
    desktopTitle:document.querySelector('[data-win-title]').textContent,phoneArtist:document.querySelector('[data-phone-artist]').textContent,
    desktopArtist:document.querySelector('[data-win-artist]').textContent,phoneCover:document.querySelector('[data-phone-cover]').currentSrc,
    desktopCover:document.querySelector('[data-win-cover]').currentSrc,naturalWidth:document.querySelector('[data-phone-cover]').naturalWidth}));
  assert.equal(result.phoneTitle,result.desktopTitle,`${label}: track title must match`);
  assert.equal(result.phoneArtist,result.desktopArtist,`${label}: artist must match`);
  assert.equal(result.phoneCover,result.desktopCover,`${label}: cover must match`);
  coverChecks.push({label,...result});return result;
 }
 async function checkDemoControls(label) {
  for(const selector of ['[data-phone-prev]','[data-phone-play]','[data-phone-next]','[data-phone-mute]','[data-phone-volume]']) {
    await page.$eval(selector,n=>n.scrollIntoView({block:'center',inline:'nearest'}));
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const result=await page.$eval(selector,n=>{
      const rect=n.getBoundingClientRect(),hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
      return {x:rect.x,y:rect.y,width:rect.width,height:rect.height,
        insideViewport:rect.left>=-.5&&rect.right<=innerWidth+.5&&rect.top>=-.5&&rect.bottom<=innerHeight+.5,
        centerHit:hit===n||n.contains(hit)};
    });
    assert.equal(result.insideViewport,true,`${label} ${selector}: cropped control`);
    assert.equal(result.centerHit,true,`${label} ${selector}: covered control`);
    assert.ok(result.width>=24&&result.height>=24,`${label} ${selector}: rendered target too small`);
    controlChecks.push({label,selector,...result});
  }
 }
 async function captureHome(width) {
  await checkCoverSync(`cover@${width}`);await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:resolve(output,`home-${width}.png`),fullPage:false});
  await page.screenshot({path:resolve(output,`home-${width}-full.png`),fullPage:true});
  const caption=await page.evaluate(()=>({captionTop:document.querySelector('[data-stage] figcaption').getBoundingClientRect().top,
    phoneBottom:document.querySelector('.demo-phone').getBoundingClientRect().bottom}));
  captionChecks.push({width,...caption});
  assert.ok(caption.captionTop>=caption.phoneBottom,`caption@${width}: phone overlaps caption ${JSON.stringify(caption)}`);
 }
 for(const width of [1440,390]) for(const path of ['/','/download','/guide','/changelog','/privacy']) {
  await visit(path,width);
  resources.push({path,width,...await page.evaluate(()=>({
    transferredBytes:performance.getEntriesByType('resource').reduce((n,r)=>n+r.transferSize,0),
    requests:performance.getEntriesByType('resource').map(r=>({path:new URL(r.name).pathname,bytes:r.encodedBodySize})),
    domNodes:document.querySelectorAll('*').length,
  }))});
  await audit(`${path}@${width}`);
  await layout(`${path}@${width}`);
  assert.equal(await page.$$eval('h1',nodes=>nodes.length),1);
  assert.equal(await page.$('header a[href="/changelog"]'),null,'release notes do not belong in the main navigation');
  assert.ok(await page.$('footer a[href="/changelog"]'),'version information stays available');
  if (path==='/guide') {
    assert.equal(await page.$$eval('.questions details[open]',nodes=>nodes.length),0);
    await page.screenshot({path:resolve(output,`questions-${width}.png`),fullPage:true});
    await page.click('#pair summary');
    await page.waitForSelector('#pair[open] .answer',{visible:true});
    await page.click('#pair summary');
    await page.evaluate(()=>{ location.hash='#timer'; });
    await page.waitForSelector('#timer[open] .answer',{visible:true,timeout:3000});
    await layout(`timer help@${width}`);
    assert.ok(await page.evaluate(()=>document.querySelector('#timer summary').getBoundingClientRect().top >=
      document.querySelector('#siteHeader').getBoundingClientRect().bottom),'linked answer is clear of the header');
    await page.screenshot({path:resolve(output,`guide-${width}.png`)});
  }
  if (path==='/download') {
    if(width===1440) await page.screenshot({path:resolve(output,'download-1440.png'),fullPage:true});
    assert.ok(await page.$('a.download-primary[href*="/releases/download/"]'));
    assert.equal(await page.evaluate(()=>document.querySelector('#copy-page').getBoundingClientRect().top <
      document.querySelector('.download-primary').getBoundingClientRect().top),width===390,'mobile visitors can send the link to their PC first');
  }
  if (expectedSiteOrigin) {
    assert.equal(await page.$eval('link[rel=canonical]',n=>n.href),new URL(path,expectedSiteOrigin).href,'production canonical must match the confirmed website domain');
    assert.equal(await page.$('meta[name=robots][content*="noindex"]'),null,'production pages must be indexable');
  } else {
    assert.equal(await page.$('link[rel=canonical]'),null,'unconfirmed website domain must not emit a canonical');
    assert.equal(await page.$eval('meta[name=robots]',n=>n.content),'noindex, follow');
  }
  const broken=await page.evaluate(async()=>{
    const links=[...document.querySelectorAll('a[href]')].map(a=>new URL(a.href)).filter(u=>u.origin===location.origin);
    const broken=[];
    for(const href of [...new Set(links.map(u=>u.href))]) {
      const url=new URL(href); const response=await fetch(url.pathname);
      if(!response.ok){broken.push(href);continue;}
      if(url.hash){const doc=new DOMParser().parseFromString(await response.text(),'text/html');if(!doc.getElementById(decodeURIComponent(url.hash.slice(1))))broken.push(href);}
    }return broken;
  });assert.deepEqual(broken,[],'internal links and fragments must exist');
  if(path==='/') {await checkHomeStructure();await checkDemoControls(`controls@${width}`);await captureHome(width);}
  else if(width===390&&path==='/download') {
    await page.screenshot({path:resolve(output,'download-390.png'),fullPage:true});
    // Test both clipboard outcomes without overwriting the user's clipboard.
    await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw new Error('denied')};});
    await page.click('#copy-page');
    await page.waitForSelector('#share-link',{visible:true,timeout:3000});
    await layout('manual copy fallback');
    await page.evaluate(()=>{navigator.clipboard.writeText=async text=>{window.copied=text};});
    await page.click('#copy-page');
    await page.waitForFunction(()=>document.querySelector('#share-link').hidden,{timeout:3000});
    assert.equal(await page.evaluate(()=>window.copied),new URL('/download',base).href);
  }
 }
 await visit('/');
 const initial=await checkCoverSync('initial');
 const wave=await page.$eval('.spectrum path',n=>n.getAttribute('d'));
 assert.ok(wave && wave.split('M').length>100,'spectrum is drawn around the record');
 await page.waitForFunction(first=>document.querySelector('.spectrum path').getAttribute('d')!==first,{},wave);
 await page.evaluate(()=>window.scrollTo(0,document.querySelector('.home-hero').offsetHeight*.42));
 await page.waitForFunction(()=>document.querySelector('.platter').getBoundingClientRect().top >
   document.querySelector('.record-slot').getBoundingClientRect().top + 40);
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.click('[data-phone-next]');await page.waitForFunction(old=>document.querySelector('[data-phone-title]').textContent!==old,{},initial.phoneTitle);
 const next=await checkCoverSync('next');assert.notEqual(next.phoneCover,initial.phoneCover,'changing track changes both covers');
 await page.click('[data-phone-prev]');await page.waitForFunction(old=>document.querySelector('[data-phone-title]').textContent===old,{},initial.phoneTitle);
 const previous=await checkCoverSync('previous');assert.equal(previous.phoneCover,initial.phoneCover);
 await page.click('[data-phone-play]');await page.waitForFunction(()=>document.querySelector('[data-win-status]').textContent.includes('暂停'));
 assert.equal(await page.$eval('[data-phone-play]',n=>n.getAttribute('aria-label')),'播放');
 assert.equal(await page.$eval('.record-label',n=>getComputedStyle(n).animationPlayState),'paused');
 assert.equal(await page.$eval('.spectrum path',n=>n.hasAttribute('d')),false);
 await page.click('[data-phone-play]');await page.waitForFunction(()=>document.querySelector('[data-phone-play]').getAttribute('aria-label')==='暂停');
 assert.equal(await page.$eval('.record-label',n=>getComputedStyle(n).animationPlayState),'running');
 assert.ok(await page.$eval('[data-win-status]',n=>n.textContent.includes('播放')));
 await page.click('[data-phone-mute]');await page.waitForFunction(()=>document.querySelector('[data-win-vol-text]').textContent==='已静音');
 assert.equal(await page.$eval('[data-phone-mute]',n=>n.getAttribute('aria-label')),'取消静音');
 await page.$eval('[data-phone-volume]',n=>{n.value='30';n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));});
 await page.waitForFunction(()=>/^30\s*%?$/.test(document.querySelector('[data-win-vol-text]').textContent.trim()));
 assert.equal(await page.$eval('[data-phone-volume]',n=>n.value),'30');
 await audit('interactive playback and volume');
 // 模拟整页被统一改色，核对 125% 像素比下的透明叠层、按钮和音量条。
 assert.equal(await page.$eval('meta[name=color-scheme]',n=>n.content),'only dark');
 await page.setViewport({width:1521,height:703,deviceScaleFactor:1.25});
 const probeSurfaces=()=>page.evaluate(()=>{
   const layers=['.home-intro','.record-slot','.spectrum','.demo-desktop-body','.demo-phone-track',
     '.demo-transport','.demo-phone-volume','.showcase figcaption','.sleep-time','.sleep-action'];
   const controls=['.home-actions .btn-primary','.demo-play','.demo-volume-track','[data-win-vol]','.demo-bars i'];
   const styles=selector=>getComputedStyle(document.querySelector(selector));
   return {
     layers:layers.map(s=>styles(s).backgroundColor),
     controls:controls.map(s=>styles(s).backgroundColor),
     icons:['.home-actions .btn-primary svg','.demo-play svg'].map(s=>styles(s).color),
   };
 });
 const normal=await probeSurfaces();
 const recolor=await page.addStyleTag({content:`
   html, body, body * {background-color:#181a1b !important; color:#e8e6e3 !important; border-color:#736b5e !important}
   .sleep-preview svg {background-color:#181a1b !important}
 `});
 await pause(450);
 assert.deepEqual(await probeSurfaces(),normal,'automatic recoloring must preserve overlays and controls');
 assert.ok(await page.evaluate(()=>document.querySelector('.spectrum').getBoundingClientRect().top >=
   document.querySelector('#siteHeader').getBoundingClientRect().bottom),'spectrum clears navigation at 125%');
 await page.screenshot({path:resolve(output,'hero-recolor.png')});
 // 模拟滚轮逐格跳动，检查唱片没有先随页面跳走再回弹，交接时两者保持同心。
 const wheel=await page.evaluate(async()=>{
   const disc=document.querySelector('.platter'), dial=document.querySelector('.dial');
   const nextFrame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
   const center=el=>{const r=el.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]};
   let last=center(disc)[1], jump=0, drift=0, overlaps=0;
   for(const top of [100,200,300,400,500,400,300,200,100,0]){
     window.scrollTo({top,behavior:'instant'});
     for(let i=0;i<6;i++){
       await nextFrame();
       const [x,y]=center(disc), alpha=Number(getComputedStyle(disc).opacity);
       jump=Math.max(jump,Math.abs(y-last));
       last=y;
       if(alpha>0 && alpha<1){
         const [u,v]=center(dial);
         drift=Math.max(drift,Math.hypot(u-x,v-y));
         overlaps++;
       }
     }
   }
   return {jump,drift,overlaps};
 });
 layouts.push({label:'stepped scroll at 125%',...wheel});
 assert.ok(wheel.jump<20,`record jumped ${wheel.jump}px between frames`);
 assert.ok(wheel.overlaps>0 && wheel.drift<2,`record and timer diverged: ${JSON.stringify(wheel)}`);
 await page.waitForFunction(()=>getComputedStyle(document.querySelector('.showcase figcaption')).opacity==='1',
   {timeout:2500});
 const resumed=await page.$eval('.spectrum path',p=>p.getAttribute('d'));
 await page.waitForFunction(prev=>document.querySelector('.spectrum path').getAttribute('d')!==prev,{timeout:2500},resumed);
 // 唱片越过定时区边缘的中间帧。临时允许命中装饰层，验证实际绘制顺序。
 const probeDisc=await page.addStyleTag({content:'.vinyl {pointer-events:auto !important}'});
 for (const y of [300,350,300]) {
   await page.evaluate(top=>window.scrollTo({top,behavior:'instant'}),y);
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   const result=await page.evaluate(()=>{
     const disc=document.querySelector('.vinyl');
     const rect=disc.getBoundingClientRect();
     const edge=document.querySelector('.night').getBoundingClientRect().top;
     const x=rect.left+rect.width/2;
     return [-8,8,40].map(dy=>disc.contains(document.elementFromPoint(x,edge+dy)));
   });
   assert.deepEqual(result,[true,true,true],`vinyl crosses the opaque section edge at scrollY=${y}`);
 }
 await page.screenshot({path:resolve(output,'record-crossing.png')});
 await probeDisc.evaluate(style=>style.remove());
 // 滚动至表盘，确认可交互位置与唱片转场的落点一致。
 await page.$eval('.night',n=>n.scrollIntoView({block:'center',behavior:'instant'}));
 await page.waitForFunction(()=>{
    const dial=document.querySelector('.sleep-preview');
    const {x,y,width,height}=dial.getBoundingClientRect();
    return getComputedStyle(document.querySelector('.platter')).opacity==='0' &&
      dial.contains(document.elementFromPoint(x+width/2,y+height/2));
 },{timeout:3000});
 const checkTimerText=async()=>{
   const visible=await page.$$eval('.sleep-time, .sleep-action',labels=>labels.map(label=>{
     const {x,y,width,height}=label.getBoundingClientRect();
     return label.contains(document.elementFromPoint(x+width/2,y+height/2));
   }));
   assert.deepEqual(visible,[true,true],'timer text must be in front of the progress ring');
 };
 await checkTimerText();
 await page.screenshot({path:resolve(output,'dial-recolor.png')});
 await page.click('.sleep-preview');
 await page.waitForFunction(()=>document.querySelector('.sleep-time').textContent!=='15:00');
 await page.click('.sleep-preview');
 assert.equal(await page.$eval('.sleep-time',n=>n.textContent),'15:00');
 await page.click('.sleep-preview');
 await page.waitForSelector('.sleep-preview.finished',{timeout:8000});
 assert.equal(await page.$eval('.sleep-time',n=>n.textContent),'00:00');
 await checkTimerText();
 await recolor.evaluate(style=>style.remove());
 assert.equal(await page.$eval('[data-phone-play]',n=>n.getAttribute('aria-label')),'播放');
 assert.equal(await page.$eval('[data-win-status]',n=>n.textContent),'已暂停');
 await visit('/',390,844);await page.click('#menuBtn');
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),false);
 await audit('expanded mobile navigation');
 await page.screenshot({path:resolve(output,'mobile-menu.png')});
 await page.keyboard.press('Escape');
 assert.equal(await page.evaluate(()=>document.activeElement.id),'menuBtn');
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),true);
 await page.click('#menuBtn');await page.focus('.mobile-drawer-actions a:last-child');await page.keyboard.press('Tab');
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),true,'leaving disclosure by keyboard should close it');
 await page.click('#menuBtn');await page.click('main h1');
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),true);
 for(const [width,height] of [[320,568],[820,1180],[1120,800]]) {
  await visit('/',width,height);await checkHomeStructure();await layout(`home@${width}`);
  assert.equal(await page.$eval('.header-inner .brand-name',n=>n.getBoundingClientRect().height<30),true,'brand must stay on one line');
  assert.equal(await page.evaluate(()=>{const menu=document.querySelector('#menuBtn').getBoundingClientRect();return !menu.width||document.querySelector('.header-inner .brand').getBoundingClientRect().right<=menu.left;}),true,'header menu must not overlap brand');
  await checkDemoControls(`controls@${width}`);await captureHome(width);
  if(width===820) await audit('tablet homepage');
 }
 // The ordinary target checks scroll into view. Here the initial fold itself matters.
 for (const [width,height] of [[1536,1024],[1280,720],[681,760],[390,844],[360,640],[320,568]]) {
  await visit('/',width,height);
  const fold=await page.evaluate(()=>{
    const rect=selector=>document.querySelector(selector).getBoundingClientRect();
    const next=rect('[data-phone-next]');
    return {
      captionBottom:rect('[data-stage] figcaption').bottom,
      nextBottom:next.bottom,volumeBottom:rect('[data-phone-volume]').bottom,
      desktopBottom:rect('[data-win-vol-text]').bottom,phoneTop:rect('.demo-phone').top,
      phoneLeft:rect('.demo-phone').left,desktopRight:rect('[data-win-vol-text]').right,
      canSkip:document.elementFromPoint(next.x+next.width/2,next.y+next.height/2)?.closest('[data-phone-next]')!=null,
    };
  });
  assert.ok(fold.canSkip && fold.nextBottom<=height,`next on first screen @${width}x${height}`);
  assert.ok(fold.desktopBottom<=fold.phoneTop || fold.desktopRight<=fold.phoneLeft,'volume must remain clear of phone');
  if(width>=901 || width===390) assert.ok(fold.captionBottom<=height,`demo hint above fold @${width}`);
  layouts.push({label:'first screen',width,height,...fold});
  await page.screenshot({path:resolve(output,`fold-${width}x${height}.png`)});
  if(width!==1536 && width!==390) continue;
  for(const [index,scene] of ['coast','evening','woodland','coast'].entries()) {
    if(index>0) await page.click('[data-phone-next]');
    await page.waitForFunction(name=>{
      const layer=document.querySelector('[data-scene][data-active="true"]');
      return layer?.dataset.scene===name && layer.complete && layer.naturalWidth>0 &&
        getComputedStyle(layer).opacity==='1' && layer.currentSrc===document.querySelector('[data-phone-cover]').currentSrc;
    },{timeout:4000},scene);
    await checkCoverSync(`${scene}@${width}`);
    if(scene!=='coast') await page.screenshot({path:resolve(output,`scene-${scene}-${width}.png`)});
  }
  // Skip quickly, then step back before the first crossfade finishes.
  await page.click('[data-phone-next]');await page.click('[data-phone-next]');await page.click('[data-phone-prev]');
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-scene]')].every(layer=>
    getComputedStyle(layer).opacity===(layer.dataset.scene==='evening'?'1':'0')),{timeout:4000});
  await page.click('[data-phone-mute]');
  assert.equal(await page.$eval('[data-phone-volume]',n=>n.value),'0');
  await page.click('[data-phone-mute]');
  assert.equal(await page.$eval('[data-phone-volume]',n=>n.value),'64');
  await page.focus('[data-phone-volume]');await page.keyboard.press('ArrowRight');
  assert.equal(await page.$eval('[data-win-vol-text]',n=>n.textContent),'65%');
 }
 await visit('/',844,390);await page.click('#menuBtn');
 const landscapeMenu=await page.evaluate(()=>({headerBottom:document.querySelector('.header-inner').getBoundingClientRect().bottom,
  drawerTop:document.querySelector('#mobileDrawer').getBoundingClientRect().top,drawerBottom:document.querySelector('#mobileDrawer').getBoundingClientRect().bottom,viewportHeight:innerHeight}));
 layouts.push({label:'landscape menu',...landscapeMenu});
 await page.screenshot({path:resolve(output,'landscape-menu.png')});
 assert.ok(landscapeMenu.drawerTop>=landscapeMenu.headerBottom,'landscape menu follows actual header height');
 assert.ok(landscapeMenu.drawerBottom<=landscapeMenu.viewportHeight,`short landscape navigation stays within viewport ${JSON.stringify(landscapeMenu)}`);
 await page.setViewport({width:1440,height:900});await pause(80);
 assert.equal(await page.$eval('#mobileDrawer',n=>n.hidden),true);
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await visit('/');
 assert.equal(await page.$eval('html',n=>getComputedStyle(n).scrollBehavior),'auto');
 assert.equal(await page.$eval('.record-label',n=>getComputedStyle(n).animationName),'none');
 assert.equal(await page.$eval('.spectrum path',n=>n.hasAttribute('d')),false);
 assert.equal(await page.$eval('.platter',n=>getComputedStyle(n).transform),'none');
 await page.click('.nav-links a[href="/#workflow"]');
 await page.waitForFunction(()=>location.hash==='#workflow' &&
   document.querySelector('#setup-title').getBoundingClientRect().bottom < innerHeight);
 assert.ok(await page.evaluate(()=>document.querySelector('#setup-title').getBoundingClientRect().top >=
   document.querySelector('#siteHeader').getBoundingClientRect().bottom),'setup heading clear of sticky header');
 await page.screenshot({path:resolve(output,'workflow.png')});
 // Disable document JS before navigation: blocking external requests alone
 // does not cover the inline modules emitted by this static build.
 await page.setJavaScriptEnabled(false);
 await page.goto(base.href,{waitUntil:'networkidle0'});
 assert.equal(await page.$eval('html',n=>n.classList.contains('js-ready')),false);
 assert.equal(await page.$$eval('.reveal',nodes=>nodes.every(n=>getComputedStyle(n).opacity==='1')),true);
 await checkHomeStructure();
 assert.equal(await page.$$eval('[data-stage] button, [data-stage] input',controls=>controls.every(c=>c.disabled)),true);
 assert.equal(await page.$eval('.demo-static',n=>n.getBoundingClientRect().height>0),true);
 assert.equal(await page.$eval('.sleep-preview',n=>n.hidden),true);
 const staticTitle=await page.$eval('[data-phone-title]',n=>n.textContent);
 await page.click('[data-phone-next]');await pause(250);
 assert.equal(await page.$eval('[data-phone-title]',n=>n.textContent),staticTitle,'disabled document scripts must leave the demo static');
 fallbackChecks={javascriptDisabledBeforeNavigation:true,staticContentVisible:true,demoRemainsStatic:true};
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.screenshot({path:resolve(output,'home-no-javascript-full.png'),fullPage:true});
 assert.equal(external.length,0,'website resources must stay local');
 assert.deepEqual(errors,[]);assert.deepEqual(badResponses,[]);
 const violations=audits.reduce((n,a)=>n+a.violations.length,0);
 assert.equal(violations,0,'See checks.json for actionable automatic accessibility findings');
 await saveResults();
 console.log('PASS: interactive homepage regression and accessibility checks');
} catch(error) {
 await saveResults(error instanceof Error?error.message:String(error));
 throw error;
} finally {await browser.close();}
