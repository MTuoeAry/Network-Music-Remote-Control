/** A LAN-enabled desktop build without its native library must keep cloud control and never advertise LAN. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { WebSocketServer } from 'ws';

const source = resolve('tests/lan/bin/Debug/net10.0');
const target = resolve('.temp/lan-proof/nodll');
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(source, target, { recursive: true, filter: path => !path.toLowerCase().endsWith('datachannel.dll') });

const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await once(server, 'listening');
const port = server.address().port;
const messages = [];
let child;
try {
  const result = await new Promise((resolveResult, reject) => {
    let settled = false;
    let timeoutTimer;
    const finish = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      resolveResult(value);
    };
    server.on('connection', ws => {
      ws.on('message', raw => {
        const message = JSON.parse(raw.toString());
        messages.push(message);
        if (message.type === 'desktop.hello') {
          ws.send(JSON.stringify({
            type: 'hello.ack', role: 'desktop', serverTime: Date.now(), heartbeatIntervalMs: 25000,
            cloudVersion: 1, lanVersion: 1, epoch: 9,
          }));
        }
        if (message.type === 'desktop.command.result') finish(message.result);
      });
    });
    child = spawn('dotnet', [resolve(target, 'lan.dll'), String(port)], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.once('error', reject);
    setTimeout(() => {
      const command = { commandId: '33333333-3333-4333-8333-333333333333', name: 'play', issuedAt: Date.now() };
      for (const ws of server.clients) if (ws.readyState === 1)
        ws.send(JSON.stringify({ type: 'command.relay', command, epoch: 9, deadline: Date.now() + 5000 }));
    }, 1200);
    timeoutTimer = setTimeout(() => finish({ timeout: true, stdout }), 7000);
  });
  assert.ok(!result.timeout, 'cloud command must still complete without the native library');
  assert.equal(result.ok, true);
  assert.equal(messages.some(message => message.type === 'desktop.lan.ready'), false,
    'a missing native library must not advertise LAN direct support');
  assert.equal(messages.some(message => String(message.type).startsWith('desktop.lan.')), false);
  console.log('PASS missing native DLL keeps cloud control and never advertises LAN');
} finally {
  if (child?.pid && child.exitCode === null) child.kill();
  for (const ws of server.clients) ws.terminate();
  server.close();
}
