import { WebSocketServer } from 'ws';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await once(server, 'listening');
const messages = [];
let authenticated = false;
server.on('connection', (ws, request) => {
  authenticated =
    request.headers.authorization === 'Bearer cloud-transport-test-only-token' &&
    request.headers['x-nmrc-device-id'] === 'cloud_fixture';
  const send = (message) => ws.send(JSON.stringify(message));
  ws.on('message', (data) => {
    const message = JSON.parse(String(data));
    if (message.type === 'desktop.pair.confirm')
      send({ type: 'pair.confirmed', requestId: message.requestId, ok: true });
    if (message.type === 'desktop.hello') {
      // 在 hello.ack 之前触发一次上报，客户端应丢弃该快照。
      send({ type: 'state.request' });
      const now = Date.now();
      send({
        type: 'hello.ack',
        role: 'desktop',
        serverTime: now,
        heartbeatIntervalMs: 25000,
        cloudVersion: 1,
        epoch: 9,
      });
      send({ type: 'cloud.subscription', active: true });
      send({
        type: 'pair.pending',
        requestId: 'pair_fixture',
        clientName: '协议测试手机',
        verifyCode: '123456',
        expiresAt: now + 300000,
      });
      const command = (id) => ({ commandId: id, name: 'pause', issuedAt: now });
      send({ type: 'command.relay', command: command('expired'), epoch: 9, deadline: now - 1 });
      send({
        type: 'command.relay',
        command: command('old-session'),
        epoch: 8,
        deadline: now + 5000,
      });
      send({ type: 'command.relay', command: command('once'), epoch: 9, deadline: now + 5000 });
      send({ type: 'command.relay', command: command('once'), epoch: 9, deadline: now + 5000 });
    }
    if (message.type === 'desktop.command.result') {
      messages.push(message.result);
      if (messages.length === 4)
        send({ type: 'error', code: 'INVALID_TOKEN', message: '测试凭证已撤销', fatal: true });
    }
  });
});
try {
  const child = spawn(
    'dotnet',
    [
      'run',
      '--project',
      'tests/desktop',
      '-c',
      'Debug',
      '--',
      '--cloud-transport',
      `ws://127.0.0.1:${server.address().port}/ws`,
    ],
    { stdio: 'inherit' },
  );
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  assert.equal(authenticated, true);
  assert.equal(messages.filter((m) => m.commandId === 'once' && m.ok).length, 2);
  assert.ok(messages.filter((m) => m.commandId !== 'once').every((m) => m.ok === false));
  console.log(
    'PASS: real .NET WebSocket sends authenticated headers and only executes an eligible command',
  );
} finally {
  for (const ws of server.clients) ws.terminate();
  await new Promise((resolve) => server.close(resolve));
}
