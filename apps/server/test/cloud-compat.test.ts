import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { startServer } from '../src/index.js';

test('rollback retains cloud Cookie sessions, checks origins and revokes every window', async (t) => {
  const server = await startServer({
    host: '127.0.0.1',
    port: 0,
    dbPath: ':memory:',
    publicBaseUrl: 'https://rollback.example',
    registrationToken: null,
    coverCacheSize: 10,
    webRoot: null,
  });
  const sockets: WebSocket[] = [];
  t.after(async () => {
    sockets.forEach((s) => s.terminate());
    await server.close();
  });
  server.store.createDevice('pc', '回滚测试电脑', 'device-test-token', Date.now());
  server.store.createBinding('phone', 'pc', 'cloud-rollback-cookie-token', '测试手机', Date.now());
  const cookie = '__Host-orange_session=cloud-rollback-cookie-token';
  const origin = 'https://rollback.example';
  const base = `http://127.0.0.1:${server.port}`;
  const session = await fetch(base + '/api/session', { headers: { Cookie: cookie } });
  assert.equal(session.status, 200);
  assert.match(session.headers.get('Set-Cookie') ?? '', /HttpOnly/);
  assert.equal(((await session.json()) as { bindingId: string }).bindingId, 'phone');
  const denied = await fetch(base + '/api/session', {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
    body: JSON.stringify({ bindingToken: 'cloud-rollback-cookie-token' }),
  });
  assert.equal(denied.status, 403);
  const connect = async (requestOrigin: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, 'nmrc.v1', {
      headers: { Origin: requestOrigin, Cookie: cookie },
    });
    sockets.push(ws);
    const queue: any[] = [];
    const waiters: Array<{ type: string; resolve: (value: any) => void }> = [];
    ws.on('message', (data) => {
      const m = JSON.parse(String(data));
      const i = waiters.findIndex((w) => w.type === m.type);
      if (i >= 0) waiters.splice(i, 1)[0]!.resolve(m);
      else queue.push(m);
    });
    const take = (type: string) => {
      const i = queue.findIndex((m) => m.type === type);
      return i >= 0
        ? Promise.resolve(queue.splice(i, 1)[0])
        : new Promise<any>((resolve) => waiters.push({ type, resolve }));
    };
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'mobile.hello', protocolVersion: 1, bindingToken: '@cookie' }));
    return { ws, take };
  };
  const wrong = await connect('https://evil.example');
  assert.equal((await wrong.take('error')).code, 'INVALID_TOKEN');
  const phone = await connect(origin);
  await phone.take('hello.ack');
  phone.ws.send('{"type":"cloud.ping"}');
  await phone.take('cloud.pong');
  phone.ws.send('{"type":"cloud.presence","visible":true}');
  assert.equal((await phone.take('presence.update')).online, false);
  const revoked = await fetch(base + '/api/session', {
    method: 'DELETE',
    headers: { Origin: origin, Cookie: cookie },
  });
  assert.equal(revoked.status, 200);
  await phone.take('revoked');
  assert.notEqual(server.store.getBinding('phone')?.revokedAt, null);
  assert.equal((await fetch(base + '/api/session', { headers: { Cookie: cookie } })).status, 401);
});
