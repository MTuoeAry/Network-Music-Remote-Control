/** 真实隔离 Hub + 无播放器桌面服务：列表查询与撤销必须等服务器确认，不操作真实授权。 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { WebSocket } from 'ws';
import { startServer } from '../apps/server/dist/index.js';

const binary = resolve('tests/desktop/bin/Debug/net10.0-windows10.0.19041.0/win-x64/Nmrc.Desktop.Checks.exe');
assert.ok(existsSync(binary), 'Build tests/desktop before running the isolated binding-service check');
const temporary = resolve('.temp/binding-service-checks');
mkdirSync(temporary, { recursive: true });
const server = await startServer({
  port: 0, host: '127.0.0.1', dbPath: ':memory:', publicBaseUrl: 'http://localhost',
  registrationToken: null, coverCacheSize: 10, webRoot: null,
});
const url = `ws://127.0.0.1:${server.port}/ws`;
const now = Date.now();
server.store.createDevice('dev_binding_service', 'Isolated binding service', 'service-test-token', now);
server.store.createBinding('bnd_binding_service_old', 'dev_binding_service', 'old-binding-service-token', 'iPhone', now - 60_000);
server.store.createBinding('bnd_binding_service_keep', 'dev_binding_service', 'keep-binding-service-token', 'iPhone', now);
// 仅在隔离 fixture 中延迟第一次撤销后的真实列表发送，证明桌面方法等待服务器确认而非仅等待 send。
const originalSend = server.hub.send.bind(server.hub);
let delayedConfirmationCount = 0;
server.hub.send = (connection, message) => {
  if (message.type === 'bindings.list' && message.bindings.length === 1
    && message.bindings[0].bindingId === 'bnd_binding_service_keep' && delayedConfirmationCount === 0) {
    delayedConfirmationCount++;
    setTimeout(() => originalSend(connection, message), 200);
    return;
  }
  originalSend(connection, message);
};
const clients = [];
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
async function waitUntil(predicate, message) {
  for (let i = 0; i < 60; i++) {
    if (predicate()) return;
    await delay(50);
  }
  throw new Error(message);
}
async function mobile(token) {
  const socket = new WebSocket(url, 'nmrc.v1');
  const client = { socket, messages: [], closed: false };
  clients.push(client);
  socket.on('close', () => { client.closed = true; });
  await new Promise((done, reject) => {
    const timeout = setTimeout(() => reject(new Error('Isolated mobile handshake timed out')), 5000);
    socket.on('open', () => socket.send(JSON.stringify({ type: 'mobile.hello', protocolVersion: 1, bindingToken: token })));
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      client.messages.push(message);
      if (message.type === 'ping') socket.send(JSON.stringify({ type: 'pong', ts: message.ts }));
      if (message.type === 'hello.ack') { clearTimeout(timeout); done(); }
    });
    socket.on('error', (error) => { clearTimeout(timeout); reject(error); });
  });
  return client;
}

let child;
try {
  const oldWindows = await Promise.all([mobile('old-binding-service-token'), mobile('old-binding-service-token')]);
  const keeper = await mobile('keep-binding-service-token');
  const output = await new Promise((done, reject) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child = spawn(binary, ['--binding-service', url], {
      cwd: resolve('.'), env: { ...process.env, TEMP: temporary, TMP: temporary },
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const timeout = setTimeout(() => { timedOut = true; child.kill(); }, 20_000);
    child.stdout.on('data', (data) => { stdout += data.toString(); });
    child.stderr.on('data', (data) => { stderr += data.toString(); });
    child.on('error', (error) => { clearTimeout(timeout); reject(error); });
    child.on('exit', (code) => {
      clearTimeout(timeout);
      if (timedOut) { reject(new Error('Isolated binding-service process timed out')); return; }
      if (code !== 0) { reject(new Error(`Binding-service process failed (${code}):\n${stdout}\n${stderr}`)); return; }
      done(stdout.trim());
    });
  });
  console.log(output);
  await waitUntil(() => oldWindows.every((client) => client.closed && client.messages.some((message) => message.type === 'revoked')),
    'Revoking an old authorization must notify and close both of its open windows');
  assert.equal(keeper.closed, false);
  assert.equal(keeper.messages.some((message) => message.type === 'revoked'), false);
  assert.notEqual(server.store.getBinding('bnd_binding_service_old').revokedAt, null);
  assert.equal(server.store.getBinding('bnd_binding_service_keep').revokedAt, null);
  assert.deepEqual(server.store.listBindings('dev_binding_service').map((binding) => binding.id), ['bnd_binding_service_keep']);
  assert.equal(delayedConfirmationCount, 1, 'the delayed server confirmation must actually be exercised');
  console.log('PASS: server revocation closes all old windows and preserves the keeper authorization');
} finally {
  if (child && child.exitCode === null) child.kill();
  for (const client of clients) client.socket.terminate();
  await server.close();
}
