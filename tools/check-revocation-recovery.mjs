/**
 * Formal AppService-level revocation consistency regression.
 * Drives the isolated desktop checks binary against a loopback relay fixture.
 * No real server, credentials, installed client or player is used.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { WebSocketServer } from 'ws';

const binary = resolve('tests/desktop/bin/Debug/net10.0-windows10.0.19041.0/win-x64/Nmrc.Desktop.Checks.exe');
assert.ok(existsSync(binary), 'Build tests/desktop/Nmrc.Desktop.Checks.csproj before running this check');
const root = resolve('.temp/revocation-recovery');
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });

const httpServer = createServer((req, res) => res.writeHead(404).end());
const hub = new WebSocketServer({ noServer: true });
let state;
function resetServer(overrides) {
  for (const client of hub.clients) client.terminate();
  state = {
    accept: true, bindings: new Set(['A', 'B', 'C']), revokes: [], listRequests: [],
    sockets: [], epoch: 0, ...overrides,
  };
}
httpServer.on('upgrade', (req, socket, head) => {
  if (!state.accept) { socket.destroy(); return; }
  hub.handleUpgrade(req, socket, head, ws => {
    state.sockets.push(ws);
    ws.on('message', raw => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { return; }
      handle(ws, message);
    });
    ws.on('error', () => {});
  });
});
httpServer.listen(0, '127.0.0.1');
await new Promise(done => httpServer.once('listening', done));
const origin = `http://127.0.0.1:${httpServer.address().port}`;
const wsUrl = `ws://127.0.0.1:${httpServer.address().port}/ws`;

function send(ws, message) { if (ws.readyState === 1) ws.send(JSON.stringify(message)); }
function sendBindings(ws) {
  send(ws, {
    type: 'bindings.list',
    bindings: [...state.bindings].map(id => ({ bindingId: id, clientName: 'Phone ' + id, connected: false, boundAt: 1 })),
  });
}
function handle(ws, message) {
  const type = message.type;
  if (type === 'desktop.hello') {
    state.epoch++;
    send(ws, {
      type: 'hello.ack', role: 'desktop', serverTime: Date.now(), heartbeatIntervalMs: 25000,
      cloudVersion: 1, lanVersion: 1, epoch: state.epoch,
    });
    return;
  }
  if (type === 'cloud.ping') { send(ws, { type: 'cloud.pong' }); return; }
  if (type === 'desktop.bindings.list') {
    const index = state.listRequests.length;
    state.listRequests.push({ at: Date.now(), revokes: state.revokes.length });
    if (state.onList && state.onList(ws, index)) return;
    sendBindings(ws);
    return;
  }
  if (type === 'desktop.revoke') {
    state.revokes.push({ id: message.bindingId, at: Date.now() });
    if (state.onRevoke && state.onRevoke(ws, message.bindingId, state.revokes.length)) return;
    state.bindings.delete(message.bindingId);
    sendBindings(ws);
  }
}

const children = new Set();
async function startChild(stateDirectory) {
  const events = [], results = [], lists = [];
  const child = spawn(binary, ['--revocation-recovery', wsUrl, stateDirectory], {
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  children.add(child);
  child.once('exit', () => children.delete(child));
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.startsWith('EVENT ')) events.push(JSON.parse(line.slice(6)));
    else if (line.startsWith('RESULT ')) results.push(JSON.parse(line.slice(7)));
    else if (line.startsWith('LIST ')) lists.push(JSON.parse(line.slice(5)));
    else if (line.startsWith('STATE ')) lists.push(JSON.parse(line.slice(6)));
  });
  const wrapper = {
    child, events, results, lists,
    write: line => child.stdin.write(line + '\n'),
    async waitFor(predicate, label, timeout = 8000) {
      const until = Date.now() + timeout;
      while (Date.now() < until) {
        if (child.exitCode !== null) throw Error(`child exited while waiting for ${label}`);
        if (predicate()) return;
        await new Promise(done => setTimeout(done, 25));
      }
      throw Error(`Timeout waiting for ${label}; events=${JSON.stringify(events)} results=${JSON.stringify(results)} lists=${JSON.stringify(lists)}`);
    },
    async revoke(id) {
      const before = results.length;
      wrapper.write('revoke ' + id);
      await wrapper.waitFor(() => results.length > before, 'revoke result for ' + id);
      return results.at(-1);
    },
    async bindings() {
      const before = lists.length;
      wrapper.write('bindings');
      await wrapper.waitFor(() => lists.length > before, 'bindings list');
      return lists.at(-1);
    },
    async state() {
      const before = lists.length;
      wrapper.write('state');
      await wrapper.waitFor(() => lists.length > before, 'state');
      return lists.at(-1);
    },
    async exit() {
      wrapper.write('exit');
      if (child.exitCode === null) {
        await new Promise((done, reject) => {
          const timer = setTimeout(() => { child.kill(); reject(new Error('child did not exit')); }, 5000);
          child.once('exit', () => { clearTimeout(timer); done(); });
        });
      }
    },
  };
  return wrapper;
}
const sleep = ms => new Promise(done => setTimeout(done, ms));

try {
  // 1. Offline revoke persists across process restart, then auto-reconciles and confirms.
  {
    resetServer({ accept: false, bindings: new Set(['A', 'B']) });
    const dir = resolve(root, 'restart-' + randomUUID());
    const first = await startChild(dir);
    await sleep(500);
    const result = await first.revoke('A');
    assert.equal(result.outcome, 'Pending');
    assert.deepEqual(result.pending, ['A']);
    const saved = JSON.parse(readFileSync(resolve(dir, 'pending-revocations.json'), 'utf8'));
    assert.deepEqual(saved.bindingIds, ['A'], 'pending revocation intent must be persisted before cloud confirmation');
    await first.exit();

    resetServer({ accept: true, bindings: new Set(['A', 'B']) });
    const second = await startChild(dir);
    await second.waitFor(() => state.revokes.some(r => r.id === 'A'), 'automatic revoke resend after restart');
    assert.ok(state.listRequests.length >= 1, 'reconnect must query the latest authorization list');
    assert.equal(state.bindings.has('A'), false);
    await second.waitFor(() => second.events.some(e => e.kind === 'revocations' && e.pending.length === 0),
      'confirmed revocation after restart');
    const after = await second.bindings();
    assert.deepEqual(after.ids, ['B'], 'other valid authorization must remain');
    const pending = await second.state();
    assert.deepEqual(pending.pending, []);
    assert.deepEqual(JSON.parse(readFileSync(resolve(dir, 'pending-revocations.json'), 'utf8')).bindingIds, [],
      'confirmed revocation must be removed from persisted pending intent');
    await second.exit();
    console.log('PASS offline revocation persists across restart, auto-resends and confirms without affecting other binding');
  }

  // 2. Revoke request succeeds but confirmation is lost; repeated revoke is idempotent; new binding is allowed.
  {
    resetServer({
      accept: true, bindings: new Set(['A', 'B', 'C']),
      onRevoke: (ws, id) => {
        if (id !== 'A') return false;
        state.bindings.delete('A'); // server applied revoke, but its first confirmation/list response is lost
        return true;
      },
      onList: (ws, index) => {
        if (state.revokes.length === 1 && index === 0) return true; // drop first confirmation query
        return false;
      },
    });
    const dir = resolve(root, 'lost-ack-' + randomUUID());
    const child = await startChild(dir);
    await child.waitFor(() => state.epoch >= 1, 'first connection');
    const result = await child.revoke('A');
    assert.equal(result.outcome, 'Confirmed', 'maintenance query must recover the lost confirmation');
    assert.ok(result.ms >= 900, 'confirmation must not arrive before the lost first response is retried');
    assert.equal(state.revokes.filter(r => r.id === 'A').length, 1, 'no duplicate revoke request for lost ack');
    assert.ok(state.listRequests.length >= 2, 'lost confirmation must trigger a re-query');
    const repeat = await child.revoke('A');
    assert.equal(repeat.outcome, 'Confirmed');
    assert.equal(state.revokes.filter(r => r.id === 'A').length, 1, 'repeated revoke must be idempotent');
    state.bindings.add('D'); // same phone re-pairs and obtains a new binding identity
    const list = await child.bindings();
    assert.deepEqual(list.ids, ['B', 'C', 'D']);
    const pending = await child.state();
    assert.deepEqual(pending.pending, []);
    await child.exit();
    console.log('PASS lost confirmation recovers via re-query; repeated revoke is idempotent; new binding remains normal');
  }

  // 3. Connection drops during revoke; reconnect re-queries and re-sends once, then confirms.
  {
    resetServer({
      accept: true, bindings: new Set(['A', 'B']),
      onRevoke: (ws, id, count) => {
        if (id !== 'A' || count !== 1) return false;
        ws.close(1001, 'test network loss'); // drop before server applies/acknowledges revoke
        return true;
      },
    });
    const dir = resolve(root, 'reconnect-' + randomUUID());
    const child = await startChild(dir);
    await child.waitFor(() => state.epoch >= 1, 'first connection');
    const first = await child.revoke('A');
    assert.equal(first.outcome, 'Pending');
    await child.waitFor(() => state.epoch >= 2, 'reconnected desktop', 10000);
    await child.waitFor(() => state.revokes.filter(r => r.id === 'A').length >= 2, 'idempotent resend after reconnect', 8000);
    await child.waitFor(() => child.events.some(e => e.kind === 'revocations' && e.pending.length === 0),
      'confirmed after reconnect resend', 8000);
    const list = await child.bindings();
    assert.deepEqual(list.ids, ['B']);
    await child.exit();
    console.log('PASS connection drop during revoke reconnects, re-queries, resends and confirms');
  }

  // 4. Server never confirms; retries are bounded, pending persists, reconnect resets a fresh bounded budget.
  {
    resetServer({
      accept: true, bindings: new Set(['A', 'B']),
      onRevoke: (ws, id) => id === 'A', // never apply A while ignoring
    });
    const dir = resolve(root, 'bounded-' + randomUUID());
    const child = await startChild(dir);
    await child.waitFor(() => state.epoch >= 1, 'first connection');
    const result = await child.revoke('A');
    assert.equal(result.outcome, 'Pending');
    await child.waitFor(() => state.revokes.filter(r => r.id === 'A').length >= 4, 'bounded retry budget', 12000);
    await sleep(1800);
    assert.equal(state.revokes.filter(r => r.id === 'A').length, 4, 'automatic revocation retry must stop after its bounded budget');
    const stillPending = await child.state();
    assert.deepEqual(stillPending.pending, ['A'], 'unconfirmed revocation intent must remain pending');
    const beforeReset = child.events.length;
    resetServer({ accept: true, bindings: new Set(['A', 'B']) });
    await child.waitFor(() => state.epoch >= 1, 'fixture reconnect after server reset', 12000);
    await child.waitFor(() => state.bindings.has('A') === false, 'revoke applied after reconnect', 8000);
    await child.waitFor(() => child.events.slice(beforeReset)
      .some(e => e.kind === 'revocations' && e.pending.length === 0),
      'confirmed after reconnect budget reset', 8000);
    await child.exit();
    console.log('PASS unconfirmed revoke retries are bounded, stay pending and confirm after reconnect');
  }

  console.log('PASS revocation recovery regression passed');
} finally {
  for (const child of children) child.kill();
  for (const ws of hub.clients) ws.terminate();
  hub.close();
  await new Promise(done => httpServer.close(done));
}
