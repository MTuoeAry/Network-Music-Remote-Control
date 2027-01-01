/**
 * Run from repository root on Windows x64 with Chrome (override path via NMRC_BROWSER).
 * npm run build --workspace=@nmrc/protocol
 * dotnet build tests/lan/lan.csproj
 * node tools/check-lan-integration.mjs
 * A loopback signaling fixture and synthetic music state exercise the real C# and browser transports.
 * No public STUN, media capture, real player, device files, cloud credentials or accounts.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { WebSocketServer } from 'ws';
import { NO_CAPABILITIES } from '@nmrc/protocol';
import { isLanSdp } from '../apps/cloud/src/lan.ts';

const local = new Set(Object.values(networkInterfaces()).flat().filter(a =>
  a.family === 'IPv4' && !a.internal && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(a.address)
).map(a => a.address));
assert.ok(local.size, 'A private IPv4 interface is required for the LAN integration test');
const script = (await build({
  stdin: {
    contents: `
      import { RemoteClient } from './apps/web/src/remote';
      import { DiagRecorder } from './apps/web/src/diag';
      import { enableCloudStorage } from './apps/web/src/storage';
      enableCloudStorage();
      const client = new RemoteClient(location.origin, true);
      const diag = new DiagRecorder();
      client.attachDiagnostics(diag);
      window.client = client;
      window.diag = diag;
      client.restoreSession().then(() => client.connect());
    `,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, platform: 'browser',
})).outputFiles[0].text;
const server = createServer((req, res) => {
  if (req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<!doctype html><script src="/fixture.js"></script>');
  }
  if (req.url === '/fixture.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript' });
    return res.end(script);
  }
  if (req.url === '/api/session' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({deviceName: 'Test desktop'}));
  }
  res.writeHead(404).end();
});

const sockets = new WebSocketServer({
  server, path:'/ws',
  verifyClient: ({origin}) => !origin || origin === 'http://127.0.0.1:'+server.address().port,
});
let peerId = 'peer_11111111111111111111111111111111';
const epoch = 1;
const events = [], executed = [], cloudCommands = [], cloudReceipts = [], lanOpens = [];
let desktop, phone, ready = false, announced = false, phoneLanPending = false, fallback = false, failure;
const send = (ws, data) => ws.send(JSON.stringify(data));
function announce() {
  if (ready && phone && !announced) {
    announced = true;
    send(phone, {type:'lan.available'});
  }
}
function onFrame(ws, msg) {
  const type = msg.type;
  events.push(type);
  if (type === 'cloud.ping') { send(ws, {type:'cloud.pong'}); return; }
  if (type === 'desktop.hello' || type === 'mobile.hello') {
    const role = type.split('.')[0];
    send(ws, {type:'hello.ack',role,serverTime:Date.now(),heartbeatIntervalMs:25000,cloudVersion:1,lanVersion:1,epoch});
    if (role === 'desktop') {
      desktop = ws;
      send(ws,{type:'cloud.subscription',active:true});
    } else {
      phone = ws;
      send(ws,{type:'presence.update',deviceId:'test_desktop',online:true});
      send(ws,{type:'state.update',epoch,state:{
        seq:1,status:'playing',updatedAt:Date.now(),volume:61,muted:false,position:1,duration:180,
        player:{id:'fixture',name:'Fixture'},track:{id:'0',title:'Fixture 0',artist:'Test',album:'Example',coverId:null,duration:180},
        capabilities:{...NO_CAPABILITIES,playPause:true,next:true,previous:true,metadata:true,album:true},
      }});
    }
    announce();
    return;
  }
  if (ws === desktop) {
    switch(type) {
      case 'desktop.revoke':
        assert.equal(msg.bindingId,'binding_fixture');
        // Withhold the cloud notification until desktop-side revocation is checked.
        break;
      case 'desktop.lan.ready':
        ready = true;
        announce();
        break;
      case 'desktop.lan.offer': {
        assert.equal(msg.peerId,peerId);
        assert.ok(isLanSdp(msg.sdp, 'offer'), 'The production validator must accept the real desktop offer');
        const candidates = msg.sdp.split(/\r?\n/).filter(l=>l.startsWith('a=candidate:'));
        assert.ok(candidates.length && candidates.every(l => {
          const parts=l.split(' ');
          return parts[2].toLowerCase()==='udp' && local.has(parts[4]) && parts[7]==='host';
        }), 'Only host UDP candidates from this machine may reach Chrome');
        send(phone,{type:'lan.offer',peerId,sdp:msg.sdp});
        break;
      }
      // During the direct test no state or result is forwarded to the browser over WebSocket.
      case 'desktop.command.result':
        cloudReceipts.push(msg.result);
        if (fallback) send(phone,{type:'command.result',result:msg.result});
        break;
      case 'desktop.state':
        if (fallback) send(phone,{type:'state.update',epoch,state:msg.state});
        break;
    }
  }
  if (ws === phone) {
    switch(type) {
      case 'cloud.presence':
        if (msg.visible && ready && !phoneLanPending) send(phone,{type:'lan.available'});
        break;
      case 'mobile.lan.open':
        phoneLanPending = true;
        lanOpens.push({at:Date.now()});
        send(desktop,{type:'lan.open',peerId,bindingId:'binding_fixture'});
        break;
      case 'mobile.lan.close':
        phoneLanPending = false;
        send(desktop,{type:'lan.close',peerId:msg.peerId ?? peerId});
        break;
      case 'mobile.lan.answer':
        assert.equal(msg.peerId,peerId);
        assert.ok(isLanSdp(msg.sdp, 'answer'), 'The production validator must accept the real phone answer');
        assert.doesNotMatch(msg.sdp,/candidate:/i);
        send(desktop,{type:'lan.answer',peerId,sdp:msg.sdp});
        break;
      case 'mobile.command':
        cloudCommands.push(msg.command.name);
        assert.ok(fallback, 'Unexpected mobile command over the relay');
        send(desktop,{type:'command.relay',command:msg.command,epoch,deadline:Date.now()+5000});
        break;
    }
  }
}
sockets.on('connection',ws=>ws.on('message',raw=>{
  try { onFrame(ws, JSON.parse(raw.toString())); }
  catch(error) { failure=error; }
}));
server.listen(0,'127.0.0.1');
await once(server,'listening');
const port = server.address().port;
const sleep = ms => new Promise(done=>setTimeout(done,ms));
let browser, child;
try {
  child = spawn('dotnet',[resolve('tests/lan/bin/Debug/net10.0/lan.dll'),String(port)],{
    stdio:['pipe','pipe','inherit'], windowsHide:true,
  });
  child.once('error',error=>{failure=error;});
  createInterface({input:child.stdout}).on('line',line=>{
    if (line.startsWith('{')) executed.push(JSON.parse(line));
  });
  browser = await puppeteer.launch({
    executablePath: process.env.NMRC_BROWSER ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless:true, args:['--disable-gpu','--mute-audio','--disable-background-networking'],
  });
  const page = await browser.newPage();
  page.on('pageerror',e=>{failure=e;});
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.goto('http://127.0.0.1:'+port);
  const wait = async (predicate, label, timeout=6000) => {
    const until = Date.now()+timeout;
    while (Date.now()<until) {
      if (failure) throw failure;
      if (child.exitCode!==null) throw Error('Desktop fixture exited: '+child.exitCode);
      if (await page.evaluate(predicate)) return;
      await sleep(40);
    }
    throw Error('Timeout waiting for '+label);
  };
  await wait(()=>window.client?.getState().playback?.track?.title==='Fixture 0','initial state');
  await wait(()=>Boolean(client.lan?.lastPong),'WebRTC pong',16000);
  console.log('PASS loopback signaling and private WebRTC ping/pong');
  const holdMs = Number(process.env.NMRC_LAN_TEST_HOLD_MS) || 0;
  if (holdMs > 0) {
    // Long enough to cross the 35s cloud-freshness gate and the first desktop heartbeat.
    await page.evaluate(()=>{ window.__holdPong = client.lan.lastPong; });
    await sleep(holdMs);
    await wait(()=>Boolean(client.lan?.channel) && Boolean(client.lan?.lastPong) &&
      client.lan.lastPong > window.__holdPong &&
      performance.now() - client.lan.lastPong < 2500,'LAN stayed fresh across heartbeat boundary',5000);
    console.log('PASS LAN stayed connected for %d ms across the cloud freshness boundary', holdMs);
  }
  const start = performance.now();
  const readbackMs = Number(process.env.NMRC_LAN_TEST_READBACK_MS) || 0;
  await page.evaluate(()=>{
    window.framesReceived=[];
    window.startNext=performance.now();
    client.lan.channel.addEventListener('message',event=>{
      if (!event.data.startsWith('{')) return;
      const frame=JSON.parse(event.data);
      framesReceived.push({type:frame.type,id:frame.result?.commandId,ms:Math.round(performance.now()-startNext)});
    });
    client.sendCommand('next');
  });
  await wait(()=>framesReceived.some(f=>f.type==='command.result'),'direct receipt');
  if (readbackMs > 0) {
    // The slow read-back must not block heartbeats: ping while the command is still confirming.
    assert.equal(await page.evaluate(()=>framesReceived.some(f=>f.type==='state.update')), false,
      'new state must not arrive before the simulated read-back');
    await page.evaluate(()=>{
      window.__pongBefore = client.lan.lastPong;
      client.lan.channel.send('ping');
    });
    await wait(()=>client.lan.lastPong > window.__pongBefore,'LAN pong during slow read-back',1000);
    assert.equal(await page.evaluate(()=>framesReceived.some(f=>f.type==='state.update')), false,
      'LAN pong was blocked behind the slow player read-back');
  }
  await wait(()=>client.getState().playback?.track?.title==='Fixture 1' &&
    !client.getState().pending && framesReceived.some(f=>f.type==='command.result') &&
    framesReceived.some(f=>f.type==='state.update'),'direct receipt and read-back');
  const elapsed = Math.round(performance.now()-start);
  const frames = await page.evaluate(()=>framesReceived);
  assert.ok(frames.some(f=>f.type==='state.update'));
  if (readbackMs > 0) {
    const receipt=frames.find(f=>f.type==='command.result').ms;
    const state=frames.find(f=>f.type==='state.update').ms;
    console.log('Diagnostic: read-back delay %s ms; first receipt %d ms; first state %d ms',
      process.env.NMRC_LAN_TEST_READBACK_MS, receipt, state);
    const minGap = Math.min(1000, Math.max(0, readbackMs - 300));
    assert.ok(state - receipt >= minGap,
      `receipt must reach the phone at least ${minGap} ms before the real state (receipt ${receipt}, state ${state})`);
    assert.ok(state >= readbackMs,
      `first real state must not precede the simulated read-back (state ${state}, read-back ${readbackMs})`);
  }
  await sleep(300);
  assert.deepEqual(executed.map(c=>c.name),['next']);
  assert.ok(frames.some(f=>f.type==='command.result' && f.id===executed[0].commandId));
  assert.deepEqual(cloudCommands,[]);
  const directReport = await page.evaluate(()=>window.diag.report(client.diagnosticsStatus()));
  const directNext = directReport.traces.find(t=>t.name==='next');
  assert.equal(directNext?.path,'lan','direct command must be recorded as LAN');
  assert.equal(directNext.outcome,'confirmed');
  assert.equal(directNext.confirmedBy,'state');
  assert.ok(directNext.resultMs !== null && directNext.confirmMs !== null &&
    directNext.confirmMs >= directNext.resultMs,'diag keeps receipt before real-state confirmation');
  assert.equal(directReport.status.lan.connected,true,
    'diag status must report direct only for the open channel with fresh pong');
  assert.equal(directReport.groups.find(g=>g.name==='next' && g.path==='lan')?.count,1);
  assert.equal(await page.evaluate(()=>client.getState().transport),'lan',
    'page must report LAN transport while the channel is open with fresh pong');
  console.log('PASS next executed once; receipt and new track returned over LAN in',elapsed,'ms');
  // A slower cloud copy of the same epoch must not roll back the newer direct snapshot.
  send(phone,{type:'state.update',epoch,state:{
    seq:1,status:'playing',updatedAt:Date.now(),volume:61,muted:false,position:1,duration:180,
    player:{id:'fixture',name:'Fixture'},track:{id:'stale',title:'Stale Cloud',artist:'Test',album:'Example',coverId:null,duration:180},
    capabilities:{...NO_CAPABILITIES,playPause:true,next:true,previous:true,metadata:true,album:true},
  }});
  await sleep(150);
  assert.equal(await page.evaluate(()=>client.getState().playback?.track?.title),'Fixture 1');
  console.log('PASS same-epoch lower-seq cloud copy does not overwrite the newer LAN state');
  // A delayed relay copy of the same command should return the original result.
  const {command, executedAt} = executed[0];
  assert.deepEqual(cloudReceipts,[]);
  send(desktop,{type:'command.relay',command,epoch,deadline:Date.now()+5000});
  for (let i=0;i<60 && !cloudReceipts.length;i++) await sleep(25);
  assert.ok(cloudReceipts.some(r=>r.commandId===command.commandId && r.ok && r.executedAt===executedAt));
  assert.deepEqual(executed.map(c=>c.name),['next']);
  console.log('PASS delayed relay duplicate acknowledged without executing next twice');
  send(desktop,{type:'lan.close',peerId});
  send(phone,{type:'lan.close',peerId});
  await wait(()=>!client.lan?.channel,'LAN disconnected');
  fallback=true;
  await page.evaluate(()=>client.sendCommand('previous'));
  await wait(()=>client.getState().playback?.track?.title==='Fixture 2' && !client.getState().pending,'WebSocket fallback');
  await sleep(300);
  if (failure) throw failure;
  assert.deepEqual(executed.map(c=>c.name),['next','previous']);
  assert.deepEqual(cloudCommands,['previous']);
  const fallbackReport = await page.evaluate(()=>window.diag.report(client.diagnosticsStatus()));
  const fallbackPrev = fallbackReport.traces.find(t=>t.name==='previous');
  assert.equal(fallbackPrev?.path,'cloud','fallback command must be recorded as cloud');
  assert.equal(fallbackPrev.outcome,'confirmed');
  assert.equal(fallbackReport.status.lan.connected,false,'closed channel must not be reported as direct');
  assert.equal(await page.evaluate(()=>client.getState().transport),'cloud',
    'page must report cloud transport after the direct channel closes');
  console.log('PASS LAN closed; only the following command fell back through the relay');

  fallback=false;
  const reopen = async digit => {
    peerId = 'peer_'+digit.repeat(32);
    send(phone,{type:'lan.available'});
    await wait(()=>Boolean(client.lan?.lastPong),'WebRTC reconnection',16000);
  };
  await reopen('2');
  await wait(()=>client.getState().transport==='lan','transport back to LAN after renegotiation',3000);
  await page.evaluate(()=>client.sendCommand('setVolume',{volume:42}));
  for (let i=0;i<80 && executed.length<3;i++) await sleep(25);
  assert.equal(executed[2]?.command.volume,42);
  send(desktop,{type:'lan.close',peerId});
  send(phone,{type:'lan.close',peerId});
  await wait(()=>!client.getState().pending &&
    client.getState().error?.includes('未确认'),'unconfirmed timeout after LAN loss',7500);
  assert.equal(await page.evaluate(()=>client.getState().playback.volume),61);
  assert.deepEqual(cloudCommands,['previous']);
  assert.deepEqual(executed.map(c=>c.name),['next','previous','setVolume']);
  const timedOut = await page.evaluate(()=>window.diag.report(client.diagnosticsStatus())
    .traces.filter(t=>t.name==='setVolume').at(-1));
  assert.equal(timedOut?.outcome,'timeout','lost receipt without state change must end as timeout');
  assert.equal(timedOut.confirmMs,null);
  console.log('PASS losing the receipt and LAN link never replayed or confirmed a pending command');

  // Backgrounding closes the direct channel; foregrounding negotiates a fresh one.
  await wait(()=>Boolean(client.lan?.channel) && Boolean(client.lan?.lastPong),'LAN automatic recovery',8000);
  await page.evaluate(()=>{ window.__pongBeforeHide = client.lan.lastPong; });
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await wait(()=>!client.lan,'LAN closed while hidden');
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await wait(()=>Boolean(client.lan?.lastPong) && client.lan.lastPong > window.__pongBeforeHide,
    'WebRTC renegotiation after returning to foreground',16000);
  await page.evaluate(()=>client.sendCommand('next'));
  await wait(()=>client.getState().playback?.track?.title==='Fixture 4' && !client.getState().pending,
    'direct command after foreground recovery');
  assert.deepEqual(cloudCommands,['previous']);
  assert.deepEqual(executed.map(c=>c.name),['next','previous','setVolume','next']);
  console.log('PASS hidden closes LAN; foreground renegotiates and keeps commands off the relay');

  // A dropped direct link is renegotiated with a delayed retry instead of an immediate storm.
  await page.evaluate(()=>{ window.__pongBeforeBackoff = client.lan.lastPong; });
  const opensBeforeBackoff = lanOpens.length;
  const closeAt = Date.now();
  send(desktop,{type:'lan.close',peerId});
  send(phone,{type:'lan.close',peerId});
  await wait(()=>!client.lan?.channel,'LAN dropped for backoff');
  const backoffUntil = Date.now() + 8000;
  while (Date.now() < backoffUntil && lanOpens.length === opensBeforeBackoff) await sleep(25);
  assert.ok(lanOpens.length > opensBeforeBackoff, 'phone must retry direct negotiation after a failure');
  const retryDelay = lanOpens[opensBeforeBackoff].at - closeAt;
  assert.ok(retryDelay >= 1000 && retryDelay <= 6000, 'direct retry must be delayed with backoff: ' + retryDelay + 'ms');
  await wait(()=>Boolean(client.lan?.lastPong) && client.lan.lastPong > window.__pongBeforeBackoff,
    'WebRTC reconnect after backoff',16000);
  assert.equal(lanOpens.length - opensBeforeBackoff, 1, 'a single delayed retry reconnects without duplicates');
  console.log('PASS dropped LAN retries after %dms backoff and reconnects once', retryDelay);

  // A stale direct path (no recent pong) sends the next command over the still-open cloud link.
  const nextBeforeFallback = executed.filter(c=>c.name==='next').length;
  const cloudBeforeFallback = cloudCommands.length;
  fallback = true;
  await page.evaluate(()=>{
    client.lan.lastPong = performance.now() - 4100;
    client.sendCommand('next');
  });
  const fallbackUntil = Date.now() + 4000;
  while (Date.now() < fallbackUntil && cloudCommands.length === cloudBeforeFallback) await sleep(25);
  assert.equal(cloudCommands.length, cloudBeforeFallback + 1);
  assert.equal(cloudCommands.at(-1), 'next');
  await wait(()=>client.getState().playback?.track?.title==='Fixture 5' && !client.getState().pending,
    'cloud fallback after broken LAN path');
  assert.equal(executed.filter(c=>c.name==='next').length, nextBeforeFallback + 1);
  fallback = false;
  await page.evaluate(()=>{
    if (client.lan?.channel?.readyState === 'open') client.lan.channel.send('ping');
  });
  await wait(()=>Boolean(client.lan?.lastPong) &&
    performance.now() - client.lan.lastPong < 2500,'LAN heartbeat after fallback',8000);
  console.log('PASS stale direct path sends the next command to the cloud without duplication');

  await wait(()=>Boolean(client.lan?.channel) && Boolean(client.lan?.lastPong),'direct channel for revocation',8000);
  // Queue a second command behind the blocking pause; revocation must cancel it too.
  await page.evaluate(()=>{ client.sendCommand('pause'); client.sendCommand('next'); });
  for (let i=0;i<80 && !events.includes('desktop.revoke');i++) await sleep(25);
  assert.ok(events.includes('desktop.revoke'));
  // The desktop dropped its binding but the phone has not received any revocation message.
  // The revoked channel may already be closed (safe), or still open until the old callback returns.
  const acceptedByChannel = await page.evaluate(()=>{
    if (!client.lan?.channel) return false;
    try {
      return client.lan.tryCommand({commandId:crypto.randomUUID(),issuedAt:Date.now(),name:'next'});
    } catch { return false; }
  });
  child.stdin.write('release\n');
  await wait(()=>!client.lan?.channel,'desktop closed the revoked channel',8500);
  send(phone,{type:'revoked',reason:'Fixture revoked'});
  await wait(()=>client.getState().revoked && !client.getState().playback,'mobile revoked');
  await page.evaluate(()=>client.sendCommand('next'));
  await sleep(300);
  if (failure) throw failure;
  assert.deepEqual(executed.map(c=>c.name),['next','previous','setVolume','next','next','pause']);
  assert.deepEqual(cloudCommands,['previous','next']);
  assert.equal(executed.filter(c=>c.name==='next').length,3,
    'a revoked old channel must never execute another next');
  console.log('PASS desktop revocation cancelled the queued next and old-channel reads before notice (%s)',
    acceptedByChannel ? 'stale send accepted before close' : 'channel already closed');
} catch (error) {
  console.error('Signaling sequence',events.join(', '));
  throw error;
} finally {
  await browser?.close();
  child?.stdin.end();
  if (child?.pid && child.exitCode===null && child.signalCode===null) {
    const timer=setTimeout(()=>child.kill(),3000);
    await once(child,'exit');
    clearTimeout(timer);
  }
  for (const ws of sockets.clients) ws.terminate();
  sockets.close();
  server.close();
}
