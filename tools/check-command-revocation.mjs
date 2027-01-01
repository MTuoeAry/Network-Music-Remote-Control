/**
 * Formal regression for queued-command revocation in both desktop builds.
 * Builds tests/revocation/RevocationQueueChecks.csproj with LanDirect=false and true,
 * then drives it against a loopback relay fixture. No player or real credentials.
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { WebSocketServer } from 'ws';

const project = resolve('tests/revocation/RevocationQueueChecks.csproj');
const proofSource = resolve('.temp/lan-proof');

function build(mode) {
  const args = ['build', project, '-p:NuGetAudit=false', `-p:LanDirect=${mode}`];
  if (existsSync(proofSource)) args.push('--source', proofSource);
  const result = spawnSync('dotnet', args, { stdio: 'inherit' });
  assert.equal(result.status, 0, `failed to build revocation fixture for LanDirect=${mode}`);
  return resolve('tests/revocation/bin/Debug/net10.0/RevocationQueueChecks.dll');
}

const sleep = ms => new Promise(done => setTimeout(done, ms));

async function scenario(dll, label, body) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const child = spawn('dotnet', [dll, String(server.address().port)], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  const executed = [], received = [];
  let socket, failure;
  const pongWaiters = [];
  const send = message => socket.send(JSON.stringify(message));
  const waitFor = async (predicate, what, timeout = 5000) => {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (failure) throw failure;
      if (child.exitCode !== null) throw Error('revocation fixture exited early: ' + child.exitCode);
      if (await predicate()) return;
      await sleep(20);
    }
    throw Error(`Timeout waiting for ${what}; received=${received.map(m => m.type).join(',')} executed=${executed.map(e => e.name).join(',')}`);
  };
  const ping = () => new Promise((resolvePing, reject) => {
    const entry = () => { clearTimeout(timer); resolvePing(); };
    const timer = setTimeout(() => {
      const index = pongWaiters.indexOf(entry);
      if (index >= 0) pongWaiters.splice(index, 1);
      reject(new Error('pong timeout'));
    }, 2000);
    pongWaiters.push(entry);
    send({ type: 'ping' });
  });
  const submit = (name, bindingId = 'binding_fixture') => send({
    type: 'command.relay', bindingId,
    command: { name, commandId: randomUUID(), issuedAt: Date.now() },
    epoch: 3, deadline: Date.now() + 5000,
  });
  const names = () => executed.map(entry => entry.name);
  const fixture = {
    executed, received, submit, ping, names, send,
    waitFor,
    release: () => child.stdin.write('release\n'),
    revoke: (bindingId = 'binding_fixture') => child.stdin.write(`revoke ${bindingId}\n`),
  };
  server.on('connection', ws => {
    socket = ws;
    ws.on('message', raw => {
      try {
        const message = JSON.parse(raw.toString());
        received.push(message);
        if (message.type === 'desktop.hello') {
          send({
            type: 'hello.ack', role: 'desktop', serverTime: Date.now(), heartbeatIntervalMs: 25000,
            cloudVersion: 1, lanVersion: 1, epoch: 3,
          });
          // Ordered after ack: pong proves the client finished HelloAck and can send controls.
          send({ type: 'ping' });
        }
        if (message.type === 'pong') {
          if (pongWaiters.length) pongWaiters.shift()();
        }
      } catch (error) { failure = error; }
    });
  });
  createInterface({ input: child.stdout }).on('line', line => {
    if (!line.startsWith('{')) return;
    try { executed.push(JSON.parse(line)); } catch (error) { failure = error; }
  });
  child.on('error', error => { failure = error; });
  try {
    await waitFor(() => received.some(message => message.type === 'desktop.hello'), 'desktop hello');
    await waitFor(() => received.some(message => message.type === 'pong'), 'desktop ready after hello ack');
    await body(fixture);
    if (failure) throw failure;
    console.log('PASS', label);
  } finally {
    child.stdin.end();
    if (child.exitCode === null) {
      const timer = setTimeout(() => child.kill(), 500);
      await once(child, 'exit').catch(() => {});
      clearTimeout(timer);
    }
    for (const peer of server.clients) peer.terminate();
    await new Promise(done => server.close(done));
  }
}

async function runMode(mode) {
  const dll = build(mode);
  const prefix = `LanDirect=${mode}`;

  await scenario(dll, `${prefix}: desktop revoke skips queued command and keeps another binding`, async f => {
    f.submit('pause', 'binding_fixture');
    await f.waitFor(() => f.names().includes('pause'), 'pause executing');
    f.submit('next', 'binding_fixture');
    f.submit('play', 'other_still_valid');
    await f.ping();
    f.revoke('binding_fixture');
    await f.waitFor(() => f.received.some(m => m.type === 'desktop.revoke'), 'desktop revoke');
    f.release();
    await f.waitFor(() => f.names().includes('play'), 'other binding command executed');
    await sleep(150);
    assert.deepEqual(f.names(), ['pause', 'play']);
  });

  await scenario(dll, `${prefix}: mobile unbind notice skips queued command and keeps another binding`, async f => {
    f.submit('pause', 'binding_fixture');
    await f.waitFor(() => f.names().includes('pause'), 'pause executing');
    f.submit('next', 'binding_fixture');
    f.submit('play', 'other_still_valid');
    await f.ping();
    f.send({ type: 'binding.revoked', bindingId: 'binding_fixture' });
    await f.ping();
    f.release();
    await f.waitFor(() => f.names().includes('play'), 'other binding command executed');
    await sleep(150);
    assert.deepEqual(f.names(), ['pause', 'play']);
  });

  await scenario(dll, `${prefix}: desktop revoke blocks queue-play shortcut for that binding`, async f => {
    f.revoke('binding_fixture');
    await f.waitFor(() => f.received.some(m => m.type === 'desktop.revoke'), 'desktop revoke');
    f.submit('playQueueItem', 'binding_fixture');
    f.submit('playQueueItem', 'other_still_valid');
    await f.waitFor(() => f.executed.some(e => e.bindingId === 'other_still_valid'), 'valid queue play');
    await sleep(150);
    assert.deepEqual(f.executed.map(e => [e.name, e.bindingId]), [['playQueueItem', 'other_still_valid']]);
  });

  await scenario(dll, `${prefix}: unbind notice blocks queue-play shortcut for that binding`, async f => {
    f.send({ type: 'binding.revoked', bindingId: 'binding_fixture' });
    await f.ping();
    f.submit('playQueueItem', 'binding_fixture');
    f.submit('playQueueItem', 'other_still_valid');
    await f.waitFor(() => f.executed.some(e => e.bindingId === 'other_still_valid'), 'valid queue play');
    await sleep(150);
    assert.deepEqual(f.executed.map(e => [e.name, e.bindingId]), [['playQueueItem', 'other_still_valid']]);
  });
}

for (const mode of ['false', 'true']) await runMode(mode);
console.log('PASS queued-command revocation regression passed in both desktop builds');
