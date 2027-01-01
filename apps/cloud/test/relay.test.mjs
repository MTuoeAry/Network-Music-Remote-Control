import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { Miniflare, Log, LogLevel, convertV4MiniflareOptions } from 'miniflare';
import { idleState } from '@nmrc/protocol';

const script = (
  await build({
    entryPoints: ['src/index.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    external: ['node:*', 'cloudflare:workers'],
  })
).outputFiles[0].text;
const origin = 'https://orange.test';
const secret = () => randomBytes(32).toString('base64url');
const hash = (s) => createHash('sha256').update(s).digest('hex');

async function harness(t, options = {}) {
  const admin = secret();
  const token = secret();
  const mobileToken = secret();
  const revokedToken = secret();
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    script,
    compatibilityDate: '2026-07-01',
    compatibilityFlags: ['nodejs_compat'],
    durableObjects: { RELAY: { className: 'RelayHub', useSQLite: true } },
    bindings: {
      HUB_NAME: 'test',
      PUBLIC_ORIGIN: origin,
      MAINTENANCE_ENABLED: 'true',
      MAINTENANCE_TOKEN: admin,
      ALLOW_LEGACY_EXCHANGE: 'true',
      LEGACY_EXCHANGE_UNTIL: String(Date.now() + 3600_000),
      ...options.bindings,
    },
    serviceBindings: {
      ASSETS: () => new Response('<!doctype html><title>Orange Remote test asset</title>'),
    },
    log: new Log(LogLevel.ERROR),
    ...(options.outboundService ? { outboundService: options.outboundService } : {}),
  }));
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) {
      try {
        s.ws.close();
      } catch {}
    }
    await mf.dispose();
  });
  async function api(path, { method = 'GET', data, cookie, adminAuth = false, ...rest } = {}) {
    return mf.dispatchFetch(origin + path, {
      method,
      headers: {
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(adminAuth ? { Authorization: 'Bearer ' + admin } : {}),
        'Content-Type': 'application/json',
        ...rest.headers,
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
  }
  const imported = await api('/api/admin/import', {
    method: 'POST',
    adminAuth: true,
    data: {
      format: 1,
      devices: [{ id: 'pc', name: '测试电脑', token_hash: hash(token), created_at: 1 }],
      bindings: [
        {
          id: 'phone',
          device_id: 'pc',
          token_hash: hash(mobileToken),
          client_name: '测试手机',
          bound_at: 1,
        },
        {
          id: 'revoked',
          device_id: 'pc',
          token_hash: hash(revokedToken),
          client_name: '已撤销手机',
          bound_at: 1,
          revoked_at: 2,
        },
      ],
    },
  });
  assert.equal(imported.status, 200, await imported.text());
  async function socket(desktop = false, cookieToken = mobileToken, identity = { deviceId: 'pc', deviceToken: token }, beforeHello) {
    const response = await mf.dispatchFetch(origin + '/ws', {
      headers: {
        Upgrade: 'websocket',
        'Sec-WebSocket-Protocol': 'nmrc.v1',
        Origin: origin,
        ...(desktop
          ? { Authorization: 'Bearer ' + identity.deviceToken, 'X-Nmrc-Device-Id': identity.deviceId }
          : { Cookie: '__Host-orange_session=' + cookieToken }),
      },
    });
    assert.equal(response.status, 101, await response.text());
    const ws = response.webSocket;
    const messages = [];
    const waiting = [];
    ws.addEventListener('message', (event) => {
      const m = JSON.parse(event.data);
      const index = waiting.findIndex((w) => w.predicate(m));
      if (index >= 0) {
        const w = waiting.splice(index, 1)[0];
        clearTimeout(w.timer);
        w.resolve(m);
      } else messages.push(m);
    });
    ws.accept();
    const s = {
      ws,
      messages,
      send: (m) => ws.send(JSON.stringify(m)),
      take: (type, predicate = () => true) =>
        new Promise((resolve, reject) => {
          const matches = (m) => m.type === type && predicate(m);
          const index = messages.findIndex(matches);
          if (index >= 0) {
            resolve(messages.splice(index, 1)[0]);
            return;
          }
          const entry = {
            predicate: matches,
            resolve,
            timer: setTimeout(() => {
              waiting.splice(waiting.indexOf(entry), 1);
              reject(
                new Error('Timeout: ' + type + '; got ' + messages.map((m) => m.type).join(',')),
              );
            }, 3000),
          };
          waiting.push(entry);
        }),
    };
    sockets.push(s);
    if (beforeHello) s.send(beforeHello);
    s.send(
      desktop
        ? {
            type: 'desktop.hello',
            protocolVersion: 1,
            deviceId: identity.deviceId,
            deviceToken: identity.deviceToken,
            clientVersion: '0.4.0',
            deviceName: '测试电脑',
          }
        : { type: 'mobile.hello', protocolVersion: 1, bindingToken: '@cookie' },
    );
    s.hello = await s.take('hello.ack');
    return s;
  }
  return { mf, api, socket, token, mobileToken, revokedToken };
}

const freshIdentity = () => ({ deviceId: 'dev_' + randomUUID().replaceAll('-', ''), deviceToken: secret() });
const enrollmentHeaders = (identity, ip = '192.0.2.10') => ({
  Authorization: 'Bearer ' + identity.deviceToken, 'X-Nmrc-Device-Id': identity.deviceId,
  'CF-Connecting-IP': ip,
});
const enroll = (h, identity, ip) => h.api('/api/device/register', {
  method: 'POST', data: { deviceName: '新安装电脑' }, headers: enrollmentHeaders(identity, ip),
});
const enrollingHarness = (t) => harness(t, { bindings: { SELF_ENROLLMENT_ENABLED: 'true' } });

test('self-enrollment is closed by default and rejects cross-origin, malformed and oversized requests', async (t) => {
  const closed = await harness(t);
  assert.equal((await enroll(closed, freshIdentity())).status, 404);
  const h = await enrollingHarness(t);
  const identity = freshIdentity();
  assert.equal((await h.api('/api/device/register', { method: 'POST', data: { deviceName: 'x' } })).status, 400);
  assert.equal((await h.api('/api/device/register', { method: 'POST', data: { deviceName: 'x' },
    headers: { ...enrollmentHeaders(identity), Origin: 'https://untrusted.test' } })).status, 403);
  assert.equal((await h.api('/api/device/register', { method: 'POST', data: { deviceName: 'x' },
    headers: { ...enrollmentHeaders(identity), 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await h.api('/api/device/register', { method: 'POST', data: { deviceName: 'x'.repeat(2048) },
    headers: enrollmentHeaders(identity) })).status, 413);
  const exported = await (await h.api('/api/admin/export', { adminAuth: true })).json();
  assert.equal(exported.devices.length, 1);
});

test('native enrollment stores only a hash, requires no admin and preserves existing devices and phones', async (t) => {
  const h = await enrollingHarness(t);
  const identity = freshIdentity();
  const response = await h.mf.dispatchFetch(origin + '/api/device/register', { method: 'POST',
    headers: { ...enrollmentHeaders(identity), 'Content-Type': 'application/json' },
    body: JSON.stringify({ deviceName: '新安装电脑' }) });
  assert.equal(response.status, 201);
  const raw = await response.text();
  assert.equal(JSON.parse(raw).deviceId, identity.deviceId);
  assert.ok(!raw.includes(identity.deviceToken));
  const exported = await (await h.api('/api/admin/export', { adminAuth: true })).json();
  assert.equal(exported.devices.length, 2);
  assert.equal(exported.devices.find(d => d.id === identity.deviceId).token_hash, hash(identity.deviceToken));
  assert.equal(exported.devices.find(d => d.id === 'pc').token_hash, hash(h.token));
  assert.equal(exported.bindings.length, 2);
  assert.equal((await h.api('/api/session', { cookie: '__Host-orange_session=' + h.mobileToken })).status, 200);
  assert.ok(!JSON.stringify(exported).includes(identity.deviceToken));
});

test('concurrent retries reuse one identity, cannot change its secret and cannot reuse a different device secret', async (t) => {
  const h = await enrollingHarness(t);
  const identity = freshIdentity();
  const responses = await Promise.all(Array.from({ length: 6 }, () => enroll(h, identity)));
  assert.equal(responses.filter(r => r.status === 201).length, 1);
  assert.equal(responses.filter(r => r.status === 200).length, 5);
  assert.equal((await enroll(h, { ...identity, deviceToken: secret() })).status, 409);
  assert.equal((await enroll(h, { ...freshIdentity(), deviceToken: identity.deviceToken })).status, 409);
  const exported = await (await h.api('/api/admin/export', { adminAuth: true })).json();
  assert.equal(exported.devices.length, 2);
});

test('new enrollments are rate limited per network, while a successful identity can safely retry', async (t) => {
  const h = await enrollingHarness(t);
  const first = freshIdentity();
  assert.equal((await enroll(h, first)).status, 201);
  for (let i = 0; i < 2; i++) assert.equal((await enroll(h, freshIdentity())).status, 201);
  const limited = await enroll(h, freshIdentity());
  assert.equal(limited.status, 429);
  const retrySeconds = Number(limited.headers.get('Retry-After'));
  assert.ok(Number.isInteger(retrySeconds) && retrySeconds > 0 && retrySeconds <= 1200);
  assert.equal((await enroll(h, first)).status, 200);
  assert.equal((await enroll(h, freshIdentity(), '192.0.2.20')).status, 201);
});

test('daily issuance is bounded across networks without denying retries of already issued identities', async (t) => {
  const h = await enrollingHarness(t);
  const first = freshIdentity();
  assert.equal((await enroll(h, first)).status, 201);
  for (let i = 1; i < 10; i++) assert.equal((await enroll(h, freshIdentity(), `192.0.2.${20 + i}`)).status, 201);
  const denied = await enroll(h, freshIdentity(), '198.51.100.1');
  assert.equal(denied.status, 429);
  assert.equal((await denied.json()).error, 'ENROLLMENT_DAILY_LIMIT');
  assert.equal((await enroll(h, first)).status, 200);
});

test('registration capacity includes revocation tombstones and cannot resurrect a revoked computer', async (t) => {
  const h = await enrollingHarness(t);
  const identity = freshIdentity();
  assert.equal((await enroll(h, identity)).status, 201);
  assert.equal((await h.api('/api/admin/device/revoke', { method: 'POST', adminAuth: true, data: { deviceId: identity.deviceId } })).status, 200);
  assert.equal((await enroll(h, identity)).status, 403);
  const devices = Array.from({ length: 98 }, (_, i) => ({
    id: `capacity_${i}`, name: '历史电脑', token_hash: hash(secret()), created_at: 1, revoked_at: 2,
  }));
  assert.equal((await h.api('/api/admin/import', { method: 'POST', adminAuth: true, data: { format: 1, devices, bindings: [] } })).status, 200);
  const denied = await enroll(h, freshIdentity(), '198.51.100.9');
  assert.equal(denied.status, 503);
  assert.equal((await denied.json()).error, 'ENROLLMENT_CAPACITY');
});

test('an automatically enrolled computer still requires desktop approval and is isolated from the old phone', async (t) => {
  const h = await enrollingHarness(t);
  const identity = freshIdentity();
  assert.equal((await enroll(h, identity)).status, 201);
  const pc = await h.socket(true, undefined, identity);
  assert.ok(pc.hello.epoch > 0);
  pc.send({ type: 'desktop.pair.request' });
  const offer = await pc.take('pair.offer');
  const begin = await h.api('/api/pair', { method: 'POST', data: { pairingCode: offer.pairingCode, clientName: '新手机' } });
  assert.equal(begin.status, 202);
  const provisional = begin.headers.get('Set-Cookie').split(';')[0];
  const pending = await pc.take('pair.pending');
  assert.equal((await (await h.api('/api/pair/status', { cookie: provisional })).json()).status, 'pending');
  pc.send({ type: 'desktop.pair.confirm', requestId: pending.requestId, approve: true });
  await pc.take('bindings.list');
  const approved = await h.api('/api/pair/status', { cookie: provisional });
  assert.equal((await approved.json()).status, 'approved');
  const sessionCookie = approved.headers.get('Set-Cookie').split(';')[0];
  const session = await (await h.api('/api/session', { cookie: sessionCookie })).json();
  assert.equal(session.deviceId, identity.deviceId);
  const oldSession = await (await h.api('/api/session', { cookie: '__Host-orange_session=' + h.mobileToken })).json();
  assert.equal(oldSession.deviceId, 'pc');
});

test('cloud page remains accessible without a desktop, mobile sees offline; API never falls back to HTML', async (t) => {
  const h = await harness(t);
  assert.equal((await h.mf.dispatchFetch(origin + '/')).status, 200);
  assert.equal((await h.api('/api/missing')).status, 404);
  const phone = await h.socket();
  assert.equal((await phone.take('presence.update')).online, false);
  phone.send({
    type: 'mobile.command',
    command: { commandId: randomUUID(), name: 'next', issuedAt: Date.now() },
  });
  assert.equal((await phone.take('error')).code, 'DEVICE_OFFLINE');
});
test('authorization and origin are checked before WebSocket upgrade; imported revocations remain revoked', async (t) => {
  const h = await harness(t);
  for (const headers of [
    { Origin: origin },
    { Origin: origin, Cookie: '__Host-orange_session=' + h.revokedToken },
    { Origin: 'https://evil.test', Cookie: '__Host-orange_session=' + h.mobileToken },
  ]) {
    const response = await h.mf.dispatchFetch(origin + '/ws', {
      headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': 'nmrc.v1', ...headers },
    });
    assert.ok([401, 403].includes(response.status));
  }
});
test('client heartbeat is auto-answered and authoritative state survives multiple windows', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true),
    phone = await h.socket(),
    other = await h.socket();
  pc.send({ type: 'cloud.ping' });
  assert.equal((await pc.take('cloud.pong')).type, 'cloud.pong');
  const state = idleState(1, Date.now());
  pc.send({ type: 'desktop.state', state });
  assert.deepEqual((await phone.take('state.update')).state, state);
  assert.equal((await other.take('state.update')).state.seq, 1);
  pc.send({ type: 'desktop.state', state: { ...state, sleepTimerRemainingSec: 59 } });
  assert.equal((await phone.take('state.update')).state.sleepTimerRemainingSec, 59);
});
const queueToken = 'a'.repeat(32);
const queueState = {
  ...idleState(1, Date.now()),
  player: { id: 'cloudmusic', name: '网易云音乐' },
  status: 'playing',
  track: { title: '曲目', artist: '歌手', album: '专辑', coverId: null },
  queue: { token: queueToken, currentId: '31', currentIndex: 30, total: 31, canPlay: true },
};
const queueRequest = (args) => ({
  type: 'mobile.command',
  command: { commandId: randomUUID(), issuedAt: Date.now(), queueToken, ...args },
});

test('queue preview is ephemeral, authenticated, session scoped and cancelled on hide or revocation', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true);
  const phone = await h.socket();
  const other = await h.socket();
  const queue = { ...queueState.queue, canPreview: true };
  pc.send({ type: 'desktop.state', state: { ...queueState, queue } });
  assert.deepEqual((await phone.take('state.update')).state.queue, queue);
  const hint = { type: 'mobile.queue.preview', queueToken, issuedAt: Date.now(), index: 5 };
  phone.send({ ...hint, issuedAt: 1 });
  phone.send({ ...hint, index: 31 });
  phone.send(hint);
  const preview = await pc.take('queue.preview');
  assert.equal(preview.index, 5);
  assert.equal(preview.epoch, pc.hello.epoch);
  assert.equal(preview.queueToken, queueToken);
  assert.ok(preview.deadline >= hint.issuedAt);
  other.send({ ...hint, index: null });
  const play = queueRequest({ name: 'playQueueItem', queueItemId: '10' });
  other.send(play);
  assert.deepEqual((await pc.take('command.relay')).command, play.command);
  assert.equal(pc.messages.some(m => m.type === 'queue.preview'), false);
  assert.equal(phone.messages.some(m => m.type === 'command.dispatched'), false);
  phone.send({ type: 'cloud.presence', visible: false });
  assert.equal((await pc.take('queue.preview')).index, null);
  phone.send({ ...hint, index: 1 });
  other.send({ ...hint, index: 2 });
  assert.equal((await pc.take('queue.preview')).index, 2);
  pc.send({ type: 'desktop.revoke', bindingId: 'phone' });
  assert.equal((await pc.take('queue.preview')).index, null);
});

test('large queue pages go only to the requesting binding and cannot be replayed', async (t) => {
  const h = await harness(t);
  const other = secret();
  const imported = await h.api('/api/admin/import', {
    method: 'POST', adminAuth: true,
    data: { format: 1, devices: [], bindings: [
      { id: 'second', device_id: 'pc', token_hash: hash(other), client_name: '第二台手机', bound_at: 1 },
    ] },
  });
  assert.equal(imported.status, 200);
  const pc = await h.socket(true);
  const phone = await h.socket();
  const second = await h.socket(false, other);
  pc.send({ type: 'desktop.state', state: queueState });
  assert.deepEqual((await phone.take('state.update')).state.queue, queueState.queue);
  const read = queueRequest({ name: 'getQueue', queueOffset: 0 });
  phone.send(read);
  assert.deepEqual((await pc.take('command.relay')).command, read.command);
  second.send(read);
  assert.equal((await second.take('error')).code, 'INVALID_COMMAND');
  const text = '曲'.repeat(256);
  const items = Array.from({ length: 30 }, (_, i) => ({
    id: String(i + 1), artist: text, album: text, title: text, duration: 190.5,
  }));
  const queue = { token: queueToken, offset: 0, total: 31, items };
  const result = { commandId: read.command.commandId, ok: true, executedAt: Date.now(), queue };
  assert.ok(Buffer.byteLength(JSON.stringify(result)) > 64 * 1024);
  for (const patch of [
    { queue: undefined },
    { queue: { ...queue, token: 'b'.repeat(32) } },
    { queue: { ...queue, offset: 30, items: [{ ...items[0], id: '31' }] } },
    { queue: { ...queue, total: 32 } },
    {}, {},
  ]) pc.send({ type: 'desktop.command.result', result: { ...result, ...patch } });
  assert.deepEqual((await phone.take('command.result')).result, result);

  phone.send(read);
  assert.equal((await phone.take('error')).code, 'COMMAND_EXPIRED');
  pc.send({ type: 'desktop.state', state: { ...queueState, seq: 2 } });
  for (const client of [phone, second]) {
    await client.take('state.update', m => m.state.seq === 2);
    assert.equal(client.messages.some(m => m.type === 'command.result'), false);
  }
  assert.equal(pc.messages.some(m => m.type === 'command.relay'), false);
  const reconnected = await h.socket();
  assert.deepEqual((await reconnected.take('state.update')).state.queue, queueState.queue);
});

test('queue validation blocks stale and read-only commands and rejects pages on play receipts', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true);
  const phone = await h.socket();
  pc.send({ type: 'desktop.state', state: {
    ...queueState, queue: { ...queueState.queue, canPlay: false },
  } });
  await phone.take('state.update');
  phone.send(queueRequest({ name: 'getQueue', queueOffset: 1 }));
  assert.equal((await phone.take('error')).code, 'INVALID_COMMAND');
  for (const args of [
    { name: 'playQueueItem', queueItemId: '2' },
    { name: 'getQueue', queueToken: 'b'.repeat(32), queueOffset: 0 },
    { name: 'getQueue', queueOffset: 60 },
  ]) {
    const request = queueRequest(args);
    phone.send(request);
    const { result } = await phone.take('command.result');
    assert.equal(result.commandId, request.command.commandId);
    assert.equal(result.ok, false);
  }

  pc.send({ type: 'desktop.state', state: { ...queueState, seq: 2 } });
  await phone.take('state.update');
  const play = queueRequest({ name: 'playQueueItem', queueItemId: '2' });
  phone.send(play);
  const relay = await pc.take('command.relay');
  assert.deepEqual(relay.command, play.command);
  assert.equal(relay.deadline - relay.serverTime, 5000);
  const result = { commandId: play.command.commandId, ok: true, executedAt: Date.now() };
  const queue = { token: queueToken, total: 31, offset: 30, items: [
    { id: '31', title: '曲目', artist: '歌手', album: '专辑', duration: 23.5 },
  ] };
  pc.send({ type: 'desktop.command.result', result: { ...result, queue } });
  pc.send({ type: 'desktop.command.result', result });
  assert.deepEqual((await phone.take('command.result')).result, result);
  phone.send(play);
  assert.deepEqual((await phone.take('command.result')).result, result);
  assert.equal(pc.messages.some(m => m.type === 'command.relay'), false);
});

test('insertQueueItem requires explicit support and a distinct target, never replays after reordering', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true);
  const phone = await h.socket();
  const insert = (queueItemId = '2') => queueRequest({ name: 'insertQueueItem', queueItemId });
  for (const [i, patch] of [{}, { canInsert: false }, { canPlay: false, canInsert: true }].entries()) {
    pc.send({ type: 'desktop.state', state: { ...queueState, seq: i + 1, queue: { ...queueState.queue, ...patch } } });
    await phone.take('state.update');
    phone.send(insert());
    assert.equal((await phone.take('command.result')).result.ok, false);
  }
  const queue = { ...queueState.queue, canInsert: true };
  pc.send({ type: 'desktop.state', state: { ...queueState, seq: 4, queue } });
  assert.deepEqual((await phone.take('state.update')).state.queue, queue);
  phone.send(insert(queue.currentId));
  assert.equal((await phone.take('command.result')).result.ok, false);
  const request = insert();
  phone.send(request);
  const relay = await pc.take('command.relay');
  assert.deepEqual(relay.command, request.command);
  assert.equal(relay.deadline - relay.serverTime, 5000);
  pc.send({ type: 'desktop.state', state: { ...queueState, seq: 5,
    queue: { ...queue, currentId: '2', token: 'b'.repeat(32) } } });
  const result = { commandId: request.command.commandId, ok: true, executedAt: Date.now() };
  pc.send({ type: 'desktop.command.result', result });
  assert.deepEqual((await phone.take('command.result')).result, result);
  phone.send(request);
  assert.deepEqual((await phone.take('command.result')).result, result);
  assert.equal(pc.messages.some(m => m.type === 'command.relay'), false);
});

test('seek targets and track tokens survive the relay and are part of the command receipt', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true),
    phone = await h.socket();
  const seekToken = '0123456789abcdef0123456789abcdef';
  const state = { ...idleState(1, Date.now()), status: 'playing', position: 0, duration: 180.32, seekToken };
  state.capabilities.seek = true;
  pc.send({ type: 'desktop.state', state });
  assert.equal((await phone.take('state.update')).state.seekToken, seekToken);
  const command = { commandId: randomUUID(), name: 'seek', position: 90, seekToken, issuedAt: Date.now() };
  phone.send({ type: 'mobile.command', command });
  assert.deepEqual((await pc.take('command.relay')).command, command);
  for (const patch of [{ position: 91 }, { seekToken: 'a'.repeat(32) }]) {
    phone.send({ type: 'mobile.command', command: { ...command, ...patch } });
    assert.equal((await phone.take('error')).code, 'INVALID_COMMAND');
  }
  assert.equal(pc.messages.filter((m) => m.type === 'command.relay').length, 0);
});

test('request IDs, persistent receipts and deadlines prevent duplicate controls', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true),
    phone = await h.socket();
  const command = { commandId: randomUUID(), name: 'next', issuedAt: Date.now() };
  phone.send({ type: 'mobile.command', command });
  const relay = await pc.take('command.relay');
  assert.equal(relay.command.commandId, command.commandId);
  assert.equal(relay.epoch, pc.hello.epoch);
  assert.ok(relay.deadline <= Date.now() + 5000);
  phone.send({ type: 'mobile.command', command });
  assert.equal((await phone.take('error')).code, 'COMMAND_EXPIRED');
  const result = { commandId: command.commandId, ok: true, executedAt: Date.now() };
  pc.send({ type: 'desktop.command.result', result });
  assert.deepEqual((await phone.take('command.result')).result, result);
  phone.send({ type: 'mobile.command', command });
  assert.deepEqual((await phone.take('command.result')).result, result);
  assert.equal(pc.messages.filter((m) => m.type === 'command.relay').length, 0);
});
test('stale and non-whitelisted commands cannot reach desktop', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true),
    phone = await h.socket();
  phone.send({
    type: 'mobile.command',
    command: { commandId: randomUUID(), name: 'next', issuedAt: Date.now() - 31_000 },
  });
  assert.equal((await phone.take('error')).code, 'COMMAND_EXPIRED');
  phone.send({
    type: 'mobile.command',
    command: { commandId: randomUUID(), name: 'exec', issuedAt: Date.now() },
  });
  assert.equal((await phone.take('error')).code, 'INVALID_COMMAND');
  assert.equal(pc.messages.filter((m) => m.type === 'command.relay').length, 0);
});
test('pairing needs explicit desktop approval, issues only HttpOnly cookies and is one-use', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true);
  pc.send({ type: 'desktop.pair.request' });
  const offer = await pc.take('pair.offer');
  assert.ok(offer.expiresAt > Date.now() + 290_000 && offer.expiresAt <= Date.now() + 300_000);
  assert.ok(!offer.pairingUrl.includes(h.token));
  const begin = await h.api('/api/pair', {
    method: 'POST',
    data: { pairingCode: offer.pairingCode, clientName: '新手机' },
  });
  assert.equal(begin.status, 202);
  const provisional = begin.headers.get('Set-Cookie').split(';')[0];
  assert.match(begin.headers.get('Set-Cookie'), /HttpOnly; Secure; SameSite=Strict/);
  const request = await begin.json();
  const pending = await pc.take('pair.pending');
  assert.equal(pending.verifyCode, request.verifyCode);
  assert.equal(
    (await (await h.api('/api/pair/status', { cookie: provisional })).json()).status,
    'pending',
  );
  pc.send({ type: 'desktop.pair.confirm', requestId: pending.requestId, approve: true });
  await pc.take('bindings.list');
  const approved = await h.api('/api/pair/status', { cookie: provisional });
  assert.equal((await approved.json()).status, 'approved');
  const session = approved.headers.get('Set-Cookie');
  assert.ok(session.startsWith('__Host-orange_session='));
  assert.equal((await h.api('/api/session', { cookie: session.split(';')[0] })).status, 200);
  const again = await h.api('/api/pair', {
    method: 'POST',
    data: { pairingCode: offer.pairingCode, clientName: '其他手机' },
  });
  assert.equal((await again.json()).error, 'PAIRING_CONSUMED');
});
test('regenerating a pair code invalidates pending approvals; attempts are bounded', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true);
  pc.send({ type: 'desktop.pair.request' });
  const old = await pc.take('pair.offer');
  const begin = await h.api('/api/pair', {
    method: 'POST',
    data: { pairingCode: old.pairingCode, clientName: '待确认手机' },
  });
  const provisional = begin.headers.get('Set-Cookie').split(';')[0];
  const pending = await pc.take('pair.pending');
  pc.send({ type: 'desktop.pair.request' });
  await pc.take('pair.offer');
  pc.send({ type: 'desktop.pair.confirm', requestId: pending.requestId, approve: true });
  assert.equal((await pc.take('pair.confirmed')).ok, false);
  assert.equal(
    (await (await h.api('/api/pair/status', { cookie: provisional })).json()).error,
    'PAIRING_EXPIRED',
  );
  for (let i = 0; i < 6; i++)
    await h.api('/api/pair', {
      method: 'POST',
      data: { pairingCode: 'INVALID', clientName: '测试' },
    });
  const limited = await h.api('/api/pair', {
    method: 'POST',
    data: { pairingCode: 'INVALID', clientName: '测试' },
  });
  assert.equal(limited.status, 429);
});
test('revocation disconnects every window and prevents future sessions', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true),
    one = await h.socket(),
    two = await h.socket();
  pc.send({ type: 'desktop.revoke', bindingId: 'phone' });
  await one.take('revoked');
  await two.take('revoked');
  assert.equal(
    (await h.api('/api/session', { cookie: '__Host-orange_session=' + h.mobileToken })).status,
    401,
  );
});
test('repeated desktop revoke is idempotent and returns the current binding list', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true),
    one = await h.socket(),
    two = await h.socket();
  pc.send({ type: 'desktop.revoke', bindingId: 'phone' });
  await one.take('revoked');
  await two.take('revoked');
  const first = await pc.take('bindings.list');
  assert.equal(first.bindings.some(b => b.bindingId === 'phone'), false);
  pc.send({ type: 'desktop.revoke', bindingId: 'phone' });
  const second = await pc.take('bindings.list');
  assert.equal(second.bindings.some(b => b.bindingId === 'phone'), false);
  assert.equal(pc.messages.some(m => m.type === 'error'), false);
});
test('mobile unbind and session delete notify the desktop of binding revocation', async (t) => {
  for (const mode of ['unbind', 'delete']) {
    const h = await harness(t);
    const pc = await h.socket(true),
      phone = await h.socket();
    if (mode === 'unbind') {
      phone.send({ type: 'mobile.unbind' });
      await phone.take('revoked');
    } else {
      const response = await h.api('/api/session', {
        method: 'DELETE',
        cookie: '__Host-orange_session=' + h.mobileToken,
      });
      assert.equal(response.status, 200);
    }
    assert.deepEqual(await pc.take('binding.revoked'), {
      type: 'binding.revoked',
      bindingId: 'phone',
    });
    assert.equal(
      (await h.api('/api/session', { cookie: '__Host-orange_session=' + h.mobileToken })).status,
      401,
    );
  }
});
test('new desktop connection fences old state and starts a fresh sequence', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true),
    phone = await h.socket();
  pc.send({ type: 'desktop.state', state: idleState(100, Date.now()) });
  await phone.take('state.update');
  const replacement = await h.socket(true);
  assert.ok(replacement.hello.epoch > pc.hello.epoch);
  replacement.send({ type: 'desktop.state', state: idleState(1, Date.now()) });
  assert.equal((await phone.take('state.update')).state.seq, 1);
});
test('cover data is authenticated and isolated by device', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true);
  const bytes = Buffer.from('test-cover-payload');
  const id = hash(bytes).slice(0, 32);
  pc.send({
    type: 'desktop.cover',
    coverId: id,
    mimeType: 'image/jpeg',
    data: bytes.toString('base64'),
  });
  pc.send({ type: 'desktop.bindings.list' });
  await pc.take('bindings.list');
  assert.equal((await h.api('/api/cover/' + id)).status, 401);
  const image = await h.api('/api/cover/' + id, {
    cookie: '__Host-orange_session=' + h.mobileToken,
  });
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
});
test('legacy token exchanges through request body and survives a storage-empty session lookup', async (t) => {
  const h = await harness(t);
  const exchanged = await h.api('/api/session', {
    method: 'POST',
    data: { bindingToken: h.mobileToken },
  });
  assert.equal(exchanged.status, 200);
  const cookie = exchanged.headers.get('Set-Cookie');
  assert.ok(cookie.includes('HttpOnly'));
  const restored = await h.api('/api/session', { cookie: cookie.split(';')[0] });
  assert.equal((await restored.json()).deviceName, '测试电脑');
  assert.equal(
    (await h.api('/api/session', { method: 'POST', data: { bindingToken: h.revokedToken } }))
      .status,
    401,
  );
});

test('missing artwork requests a bounded re-upload; same sequence timer snapshots remain usable', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true);
  const bytes = Buffer.from('evicted-artwork');
  const id = hash(bytes).slice(0, 32);
  const state = {
    ...idleState(2, Date.now()),
    player: { id: 'fixture', name: '测试播放器' },
    track: { title: '测试曲目', artist: '测试歌手', album: null, coverId: id },
    capabilities: { ...idleState(0, 0).capabilities, cover: true, metadata: true },
  };
  pc.send({ type: 'desktop.state', state });
  assert.equal((await pc.take('cloud.cover.request')).coverId, id);
  pc.send({ type: 'desktop.state', state });
  pc.send({ type: 'desktop.bindings.list' });
  await pc.take('bindings.list');
  assert.equal(pc.messages.filter((m) => m.type === 'cloud.cover.request').length, 0);
  pc.send({
    type: 'desktop.cover',
    coverId: id,
    mimeType: 'image/jpeg',
    data: bytes.toString('base64'),
  });
  pc.send({ type: 'desktop.bindings.list' });
  await pc.take('bindings.list');
  assert.equal(
    (await h.api('/api/cover/' + id, { cookie: '__Host-orange_session=' + h.mobileToken })).status,
    200,
  );
});
test('auth imports are atomic and never resurrect a revoked binding', async (t) => {
  const h = await harness(t);
  const before = await (await h.api('/api/admin/export', { adminAuth: true })).json();
  const revived = { ...before, bindings: before.bindings.map((b) => ({ ...b, revoked_at: null })) };
  assert.equal(
    (await h.api('/api/admin/import', { method: 'POST', adminAuth: true, data: revived })).status,
    200,
  );
  assert.equal(
    (await h.api('/api/session', { cookie: '__Host-orange_session=' + h.revokedToken })).status,
    401,
  );
  const invalid = {
    ...before,
    devices: [
      { id: 'new', name: '临时记录', token_hash: hash('temporary'), created_at: 1 },
      { ...before.devices[0], token_hash: hash('conflicting') },
    ],
  };
  assert.equal(
    (await h.api('/api/admin/import', { method: 'POST', adminAuth: true, data: invalid })).status,
    409,
  );
  const after = await (await h.api('/api/admin/export', { adminAuth: true })).json();
  assert.equal(after.devices.length, before.devices.length);
});
test('private release proxy authenticates first, follows redirects internally and never forwards credentials to asset hosts', async (t) => {
  const binary = Buffer.from('not-an-installer: streaming integration test only');
  const info = { version: '0.4.0', sha256: hash(binary), sizeBytes: binary.length };
  const requests = [];
  const h = await harness(t, {
    bindings: {
      RELEASE_REPOSITORY: 'test-owner/test-repo',
      GITHUB_RELEASE_TOKEN: 'fixture-read-token',
    },
    outboundService: async (request) => {
      const url = new URL(request.url);
      requests.push({ host: url.hostname, authorization: request.headers.get('Authorization') });
      if (url.hostname === 'api.github.com') {
        if (url.pathname.endsWith('/assets/1')) return new Response(JSON.stringify(info));
        if (url.pathname.endsWith('/assets/2'))
          return new Response(null, {
            status: 302,
            headers: { Location: 'https://release-assets.githubusercontent.com/fixture.exe' },
          });
        return new Response(
          JSON.stringify({
            tag_name: 'v0.4.0',
            assets: [
              { id: 1, name: 'latest.json' },
              { id: 2, name: 'Nmrc.Desktop.exe', size: binary.length },
            ],
          }),
        );
      }
      return new Response(binary, { headers: { 'Content-Length': String(binary.length) } });
    },
  });
  assert.equal((await h.api('/api/desktop/update')).status, 401);
  assert.equal(requests.length, 0);
  const headers = { Authorization: 'Bearer ' + h.token, 'X-Nmrc-Device-Id': 'pc' };
  const metadata = await h.api('/api/desktop/update', { headers });
  assert.deepEqual(await metadata.json(), info);
  const download = await h.api('/api/desktop/update/download?version=0.4.0', { headers });
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), binary);
  assert.ok(
    requests
      .filter((r) => r.host === 'api.github.com')
      .every((r) => r.authorization === 'Bearer fixture-read-token'),
  );
  assert.ok(
    requests.filter((r) => r.host !== 'api.github.com').every((r) => r.authorization === null),
  );
});

test('draft update pin uses a numeric release id and rejects a mismatched tag', async (t) => {
  const binary = Buffer.from('fixture-only: draft update bytes');
  const info = { version: '0.4.1', sha256: hash(binary), sizeBytes: binary.length };
  const paths = [];
  let mismatched = false;
  const h = await harness(t, {
    bindings: {
      RELEASE_REPOSITORY: 'test-owner/test-repo',
      RELEASE_TAG: 'v0.4.1',
      RELEASE_ID: '123456',
      GITHUB_RELEASE_TOKEN: 'fixture-read-token',
    },
    outboundService: async (request) => {
      const url = new URL(request.url);
      assert.equal(url.hostname, 'api.github.com');
      assert.equal(request.headers.get('Authorization'), 'Bearer fixture-read-token');
      paths.push(url.pathname);
      if (url.pathname === '/repos/test-owner/test-repo/releases/123456')
        return new Response(JSON.stringify({
          draft: true,
          tag_name: mismatched ? 'v0.4.2' : 'v0.4.1',
          assets: [
            { id: 1, name: 'latest.json' },
            { id: 2, name: 'Nmrc.Desktop.exe', size: binary.length },
          ],
        }));
      if (url.pathname.endsWith('/assets/1')) return new Response(JSON.stringify(info));
      if (url.pathname.endsWith('/assets/2')) return new Response(binary);
      // GitHub's by-tag endpoint only exposes published releases.
      return new Response('{}', { status: 404 });
    },
  });
  const headers = { Authorization: 'Bearer ' + h.token, 'X-Nmrc-Device-Id': 'pc' };
  const metadata = await h.api('/api/desktop/update', { headers });
  assert.equal(metadata.status, 200);
  assert.deepEqual(await metadata.json(), info);
  const download = await h.api('/api/desktop/update/download?version=0.4.1', { headers });
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), binary);
  assert.ok(!paths.some((p) => p.includes('/tags/')));
  mismatched = true;
  assert.equal((await h.api('/api/desktop/update', { headers })).status, 503);
});

test('private update failures expose only source status, never credentials or signed URLs', async (t) => {
  const credential = 'fixture-read-token-not-for-output';
  const h = await harness(t, {
    bindings: {
      RELEASE_REPOSITORY: 'test-owner/test-repo',
      GITHUB_RELEASE_TOKEN: credential,
    },
    outboundService: () => new Response(JSON.stringify({
      message: credential,
      url: 'https://example.test/?sensitive=fixture',
    }), { status: 403 }),
  });
  const response = await h.api('/api/desktop/update', {
    headers: { Authorization: 'Bearer ' + h.token, 'X-Nmrc-Device-Id': 'pc' },
  });
  assert.equal(response.status, 503);
  const text = await response.text();
  assert.ok(text.includes('GitHub HTTP 403'));
  assert.ok(!text.includes(credential));
  assert.ok(!text.includes('sensitive'));
});

test('a restricted draft reports repository access separately without widening token permissions', async (t) => {
  const h = await harness(t, {
    bindings: {
      RELEASE_REPOSITORY: 'test-owner/test-repo', RELEASE_TAG: 'v0.4.1', RELEASE_ID: '123456',
      GITHUB_RELEASE_TOKEN: 'fixture-read-only-token',
    },
    outboundService: (request) => {
      assert.equal(request.headers.get('Authorization'), 'Bearer fixture-read-only-token');
      const url = new URL(request.url);
      if (url.pathname === '/repos/test-owner/test-repo') return new Response('{}');
      assert.equal(url.pathname, '/repos/test-owner/test-repo/releases/123456');
      return new Response(JSON.stringify({
        message: 'Resource not accessible by personal access token',
      }), { status: 403 });
    },
  });
  const response = await h.api('/api/desktop/update', {
    headers: { Authorization: 'Bearer ' + h.token, 'X-Nmrc-Device-Id': 'pc' },
  });
  assert.equal(response.status, 503);
  const result = await response.json();
  assert.ok(result.message.includes('凭证未获此资源读取权限'));
  assert.ok(result.message.includes('仓库可读'));
  assert.ok(!JSON.stringify(result).includes('fixture-read-only-token'));
});

test('disabled maintenance is denied before any durable object lookup', async (t) => {
  // Intentionally no RELAY binding: a closed gate must not contact an old DO.
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script, compatibilityDate: '2026-07-01', compatibilityFlags: ['nodejs_compat'],
    bindings: { MAINTENANCE_ENABLED: 'false', MAINTENANCE_TOKEN: 'fixture-maintenance-token' },
    serviceBindings: { ASSETS: () => new Response(null, { status: 404 }) },
    log: new Log(LogLevel.ERROR),
  }));
  t.after(() => mf.dispose());
  for (const [path, method] of [['/api/admin/export', 'GET'], ['/api/admin/device', 'POST']]) {
    const response = await mf.dispatchFetch(origin + path, {
      method, headers: { Origin: origin, Authorization: 'Bearer fixture-maintenance-token' },
    });
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error, 'NOT_FOUND');
  }
  assert.equal((await mf.dispatchFetch(origin + '/api/health')).status, 200);
});

test('legacy migration deadline denies exchange while existing cloud cookies remain valid', async (t) => {
  const h = await harness(t, { bindings: { LEGACY_EXCHANGE_UNTIL: String(Date.now() - 1) } });
  const denied = await h.api('/api/session', {
    method: 'POST', data: { bindingToken: h.mobileToken },
  });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error, 'MIGRATION_DISABLED');
  assert.equal((await h.api('/api/session', { cookie: '__Host-orange_session=' + h.mobileToken })).status, 200);
});

test('missing migration deadline fails closed without breaking existing cookies', async (t) => {
  const h = await harness(t, { bindings: { LEGACY_EXCHANGE_UNTIL: '' } });
  assert.equal((await h.api('/api/session', { method: 'POST', data: { bindingToken: h.mobileToken } })).status, 403);
  assert.equal((await h.api('/api/session', { cookie: '__Host-orange_session=' + h.mobileToken })).status, 200);
});

test('a second computer authorization cannot select the first computer or read its cover', async (t) => {
  const h = await harness(t);
  const otherPhone = secret();
  const imported = await h.api('/api/admin/import', {
    method: 'POST',
    adminAuth: true,
    data: {
      format: 1,
      devices: [
        { id: 'other-pc', name: '另一测试电脑', token_hash: hash(secret()), created_at: 1 },
      ],
      bindings: [
        {
          id: 'other-phone',
          device_id: 'other-pc',
          token_hash: hash(otherPhone),
          client_name: '另一测试手机',
          bound_at: 1,
        },
      ],
    },
  });
  assert.equal(imported.status, 200);
  const pc = await h.socket(true);
  const phone = await h.socket(false, otherPhone);
  assert.equal((await phone.take('presence.update')).online, false);
  phone.send({
    type: 'mobile.command',
    deviceId: 'pc',
    command: { commandId: randomUUID(), name: 'next', issuedAt: Date.now() },
  });
  assert.equal((await phone.take('error')).code, 'DEVICE_OFFLINE');
  const bytes = Buffer.from('first-computer-private-cover');
  const id = hash(bytes).slice(0, 32);
  pc.send({
    type: 'desktop.cover',
    coverId: id,
    mimeType: 'image/jpeg',
    data: bytes.toString('base64'),
  });
  pc.send({ type: 'desktop.bindings.list' });
  await pc.take('bindings.list');
  assert.equal(
    (await h.api('/api/cover/' + id, { cookie: '__Host-orange_session=' + otherPhone })).status,
    404,
  );
  assert.equal(pc.messages.filter((m) => m.type === 'command.relay').length, 0);
});

// WebRTC 建链只在现有鉴权套接字之间交换；以下 SDP 用本地测试网卡地址，不会真的开端口。
const udpHost = 'a=candidate:11 1 udp 2122260223 192.168.4.22 49601 typ host generation 0 network-id 1';
const lanDescription = (kind, extra = []) =>
  [
    'v=0',
    'o=- 1 2 IN IP4 127.0.0.1',
    's=-',
    't=0 0',
    'a=group:BUNDLE 0',
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
    'a=ice-ufrag:example',
    'a=ice-pwd:fixture-not-a-real-connection',
    'a=ice-options:trickle',
    'a=fingerprint:sha-256 ' + Array(32).fill('00').join(':'),
    'a=setup:' + (kind === 'offer' ? 'actpass' : 'active'),
    'a=mid:0',
    'a=sctp-port:5000',
    'a=max-message-size:262144',
    ...extra,
    'a=end-of-candidates',
    '',
  ].join('\r\n');
const offer = lanDescription('offer', [udpHost]);
const answer = lanDescription('answer');
const lanOffer = (peerId, sdp = offer) => ({ type: 'desktop.lan.offer', peerId, sdp });
const lanAnswer = (peerId, sdp = answer) => ({ type: 'mobile.lan.answer', peerId, sdp });
const openLan = async (pc, phone) => {
  phone.send({ type: 'mobile.lan.open', bindingId: 'untrusted-client-value', peerId: 'ignored' });
  const open = await pc.take('lan.open');
  assert.match(open.peerId, /^peer_[A-Za-z0-9_-]{16}$/);
  assert.deepEqual(open, { type: 'lan.open', peerId: open.peerId, bindingId: 'phone' });
  return open.peerId;
};
const desktopSync = async (pc) => {
  pc.send({ type: 'desktop.bindings.list' });
  await pc.take('bindings.list');
};

test('LAN SDP permits only data channels with private UDP host offers and candidate-free answers', async () => {
  const code = (await build({ entryPoints: ['src/lan.ts'], bundle: true, write: false, format: 'esm' }))
    .outputFiles[0].text;
  const { isLanSdp } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  assert.ok(isLanSdp(offer, 'offer'));
  const desktopOffer = lanDescription('offer', [
    'a=candidate:1 1 UDP 2114977791 192.168.1.2 57353 typ host',
  ])
    .replace('o=- 1 2', 'o=rtc 1325412762 0')
    .replace(': WMS', ':WMS *')
    .replace('options:trickle', 'options:ice2 trickle')
    .replace('application 9', 'application 57353')
    .replace('a=sctp-port:', 'a=sendrecv\r\na=sctp-port:')
    .replace('size:262144', 'size:16384');
  assert.ok(isLanSdp(desktopOffer, 'offer'));
  assert.ok(isLanSdp(answer, 'answer'));
  assert.ok(isLanSdp(offer.replace('0.0.0.0', '192.168.4.22'), 'offer'));
  assert.ok(isLanSdp(offer.replace('192.168.4.22', '172.31.0.1').replace(' udp ', ' UDP '), 'offer'));
  assert.ok(isLanSdp(offer.replace('192.168.4.22', '10.0.0.1').replaceAll('\r\n', '\n'), 'offer'));
  for (const ip of [
    '203.0.113.10',
    '127.0.0.1',
    '172.32.0.1',
    '169.254.1.2',
    '192.168.0.256',
    '010.0.0.1',
    '::1',
    'test.local',
  ]) {
    assert.equal(
      isLanSdp(lanDescription('offer', [udpHost, udpHost.replace('192.168.4.22', ip)]), 'offer'),
      false,
    );
  }
  for (const invalid of [
    undefined,
    {},
    answer,
    offer.replace(' udp ', ' tcp '),
    offer.replace(' host ', ' relay '),
    offer.replace(' host ', ' srflx '),
    offer.replace('49601', '65536'),
    offer.replace('49601', '0'),
    offer.replace('0.0.0.0', '10.0.0.2'),
    offer.replace('127.0.0.1', '203.0.113.10'),
    offer.replace('192.168.4.22', '192.168.4.22\rgarbage'),
    offer + 'm=audio 9 RTP/AVP 0\r\n',
    offer + 'a=remote-candidates:1 203.0.113.2 10000\r\n',
    offer + udpHost + ' raddr 10.3.1.2 rport 13\r\n',
    offer + 's=' + 'a'.repeat(12 * 1024),
  ])
    assert.equal(isLanSdp(invalid, 'offer'), false);
  assert.equal(isLanSdp(offer, 'answer'), false);
  assert.equal(isLanSdp(answer.replace('0.0.0.0', '10.0.0.1'), 'answer'), false);
  assert.equal(isLanSdp(answer + 'a=CANDIDATE:1 1 udp 2 10.0.0.1 1234 typ host', 'answer'), false);
});

test('LAN ready and open before authentication do not grant a peer', async (t) => {
  const h = await harness(t);
  const pc = await h.socket(true, undefined, undefined, { type: 'desktop.lan.ready' });
  const phone = await h.socket();
  await phone.take('presence.update');
  phone.send({ type: 'mobile.lan.open' });
  phone.send({ type: 'mobile.state.request' });
  await phone.take('presence.update');
  assert.equal(
    phone.messages.some((m) => m.type === 'lan.available'),
    false,
  );
  pc.send({ type: 'desktop.lan.ready' });
  await phone.take('lan.available');
  const other = await h.socket(false, undefined, undefined, { type: 'mobile.lan.open' });
  await other.take('lan.available');
  await desktopSync(pc);
  assert.equal(
    pc.messages.some((m) => m.type === 'lan.open'),
    false,
  );
});

test('LAN ready notices carry the active desktop epoch', async (t) => {
  const h = await harness(t),
    pc = await h.socket(true),
    phone = await h.socket();
  pc.send({ type: 'desktop.lan.ready' });
  assert.equal((await phone.take('lan.available')).epoch, pc.hello.epoch);
  const replacement = await h.socket(true);
  assert.ok(replacement.hello.epoch > pc.hello.epoch);
  replacement.send({ type: 'desktop.lan.ready' });
  assert.equal((await phone.take('lan.available')).epoch, replacement.hello.epoch);
});

test('LAN ready is opt-in, advertised to visible tabs once and again after a return to foreground', async (t) => {
  const h = await harness(t),
    pc = await h.socket(true),
    phone = await h.socket();
  assert.equal(pc.hello.lanVersion, 1);
  assert.equal(phone.hello.lanVersion, undefined);
  await phone.take('presence.update');
  phone.send({ type: 'desktop.lan.ready' });
  phone.send({ type: 'mobile.lan.open' });
  phone.send({ type: 'cloud.presence', visible: false });
  await phone.take('presence.update');
  pc.send({ type: 'desktop.lan.ready' });
  await desktopSync(pc);
  phone.send({ type: 'mobile.lan.open' });
  phone.send({ type: 'cloud.presence', visible: false });
  await phone.take('presence.update');
  await desktopSync(pc);
  assert.ok(!pc.messages.some((m) => m.type === 'lan.open'));
  assert.ok(!phone.messages.some((m) => m.type === 'lan.available'));
  phone.send({ type: 'cloud.presence', visible: true });
  await phone.take('lan.available');
  await phone.take('presence.update');
  phone.send({ type: 'cloud.presence', visible: true });
  await phone.take('presence.update');
  assert.ok(!phone.messages.some((m) => m.type === 'lan.available'));
  const tab = await h.socket();
  await tab.take('lan.available');
  const peerId = await openLan(pc, phone);
  phone.send({ type: 'cloud.presence', visible: false });
  assert.equal((await pc.take('lan.close')).peerId, peerId);
  phone.send({ type: 'cloud.presence', visible: true });
  await phone.take('lan.available');
  assert.notEqual(await openLan(pc, phone), peerId);
});

test('LAN signals are ordered, scoped to one socket, and cannot be replayed by another tab', async (t) => {
  const h = await harness(t),
    pc = await h.socket(true),
    one = await h.socket(),
    two = await h.socket();
  pc.send({ type: 'desktop.lan.ready' });
  await Promise.all([one.take('lan.available'), two.take('lan.available')]);
  const a = await openLan(pc, one),
    b = await openLan(pc, two);
  assert.notEqual(a, b);
  await one.take('presence.update');
  await two.take('presence.update');
  one.send(lanAnswer(a));
  one.send({ type: 'mobile.lan.open' });
  one.send({ type: 'mobile.lan.close', peerId: b });
  one.send({ type: 'mobile.state.request' });
  await one.take('presence.update');
  pc.send({ ...lanOffer(a), extra: 'ignored' });
  assert.deepEqual(await one.take('lan.offer'), { type: 'lan.offer', peerId: a, sdp: offer });
  two.send(lanAnswer(a));
  two.send({ type: 'mobile.state.request' });
  await two.take('presence.update');
  one.send(lanAnswer(a));
  assert.deepEqual(await pc.take('lan.answer'), { type: 'lan.answer', peerId: a, sdp: answer });
  pc.send(lanOffer(a));
  one.send(lanAnswer(a));
  one.send({ type: 'mobile.lan.close', peerId: a });
  assert.equal((await pc.take('lan.close')).peerId, a);
  pc.send(lanOffer(a));
  pc.send(lanOffer(b));
  assert.equal((await two.take('lan.offer')).peerId, b);
  pc.send({ type: 'desktop.lan.close', peerId: b });
  assert.equal((await two.take('lan.close')).peerId, b);
  await desktopSync(pc);
  assert.ok(!pc.messages.some((m) => m.type.startsWith('lan.')));
  assert.ok(!one.messages.some((m) => m.type === 'lan.offer'));
});

test('LAN pending open can be cancelled before the offer arrives', async (t) => {
  const h = await harness(t),
    pc = await h.socket(true),
    phone = await h.socket();
  pc.send({ type: 'desktop.lan.ready' });
  await phone.take('lan.available');
  const pending = await openLan(pc, phone);
  phone.send({ type: 'mobile.lan.close', peerId: 'peer_not_the_pending_one' });
  phone.send({ type: 'mobile.lan.open' });
  phone.send({ type: 'mobile.lan.close' });
  assert.equal((await pc.take('lan.close')).peerId, pending);
  const next = await openLan(pc, phone);
  assert.notEqual(next, pending);
});

test('LAN negotiation closes on unsafe SDP and cloud commands remain usable', async (t) => {
  const h = await harness(t),
    pc = await h.socket(true),
    phone = await h.socket();
  pc.send({ type: 'desktop.lan.ready' });
  await phone.take('lan.available');
  const bad = await openLan(pc, phone);
  pc.send(lanOffer(bad, offer.replace('192.168.4.22', '203.0.113.1')));
  assert.equal((await phone.take('lan.close')).peerId, bad);
  assert.equal((await pc.take('lan.close')).peerId, bad);
  assert.ok(!phone.messages.some((m) => m.type === 'lan.offer'));
  const id = await openLan(pc, phone);
  pc.send(lanOffer(id));
  await phone.take('lan.offer');
  phone.send(lanAnswer(id, offer));
  assert.equal((await pc.take('lan.close')).peerId, id);
  assert.ok(!pc.messages.some((m) => m.type === 'lan.answer'));
  const command = { name: 'pause', issuedAt: Date.now(), commandId: randomUUID() };
  phone.send({ type: 'mobile.command', command });
  assert.deepEqual((await pc.take('command.relay')).command, command);
});

test('LAN sessions stop at desktop epoch changes and either endpoint disconnecting', async (t) => {
  const h = await harness(t),
    pc = await h.socket(true),
    phone = await h.socket();
  pc.send({ type: 'desktop.lan.ready' });
  await phone.take('lan.available');
  const old = await openLan(pc, phone);
  const next = await h.socket(true);
  assert.equal((await phone.take('lan.close')).peerId, old);
  next.send({ type: 'desktop.lan.ready' });
  await phone.take('lan.available');
  next.send(lanOffer(old));
  const id = await openLan(next, phone);
  assert.notEqual(id, old);
  assert.ok(!phone.messages.some((m) => m.type === 'lan.offer'));
  phone.ws.close();
  assert.equal((await next.take('lan.close')).peerId, id);
  const fresh = await h.socket();
  await fresh.take('lan.available');
  const third = await openLan(next, fresh);
  next.ws.close();
  assert.equal((await fresh.take('lan.close')).peerId, third);
});

test('LAN closes every session on desktop revocation, phone sign-out or device retirement', async (t) => {
  for (const action of ['desktop', 'phone', 'retire']) {
    const h = await harness(t),
      pc = await h.socket(true),
      phone = await h.socket();
    pc.send({ type: 'desktop.lan.ready' });
    await phone.take('lan.available');
    const peerId = await openLan(pc, phone);
    if (action === 'desktop') pc.send({ type: 'desktop.revoke', bindingId: 'phone' });
    if (action === 'phone')
      assert.equal(
        (
          await h.api('/api/session', {
            method: 'DELETE',
            cookie: '__Host-orange_session=' + h.mobileToken,
          })
        ).status,
        200,
      );
    if (action === 'retire')
      assert.equal(
        (
          await h.api('/api/admin/device/revoke', {
            method: 'POST',
            data: { deviceId: 'pc' },
            adminAuth: true,
          })
        ).status,
        200,
      );
    assert.equal((await pc.take('lan.close')).peerId, peerId);
    assert.equal((await phone.take('lan.close')).peerId, peerId);
    if (action !== 'retire') await phone.take('revoked');
  }
});

test('LAN peer count is bounded across tabs sharing a binding', async (t) => {
  const h = await harness(t),
    pc = await h.socket(true);
  pc.send({ type: 'desktop.lan.ready' });
  await desktopSync(pc);
  for (let i = 0; i < 4; i++) await openLan(pc, await h.socket());
  const last = await h.socket();
  await last.take('presence.update');
  last.send({ type: 'mobile.lan.open' });
  last.send({ type: 'mobile.state.request' });
  await last.take('presence.update');
  await desktopSync(pc);
  assert.ok(!pc.messages.some((m) => m.type === 'lan.open'));
});

test('a different desktop cannot revoke a phone or intercept its LAN connection', async (t) => {
  const h = await enrollingHarness(t);
  const other = freshIdentity();
  assert.equal((await enroll(h, other)).status, 201);
  const pc = await h.socket(true),
    phone = await h.socket(),
    second = await h.socket(true, undefined, other);
  pc.send({ type: 'desktop.lan.ready' });
  await phone.take('lan.available');
  const id = await openLan(pc, phone);
  second.send({ type: 'desktop.lan.ready' });
  second.send(lanOffer(id));
  second.send({ type: 'desktop.lan.close', peerId: id });
  second.send({ type: 'desktop.revoke', bindingId: 'phone' });
  await second.take('bindings.list');
  assert.equal(
    (await h.api('/api/session', { cookie: '__Host-orange_session=' + h.mobileToken })).status,
    200,
  );
  pc.send(lanOffer(id));
  assert.equal((await phone.take('lan.offer')).peerId, id);
  phone.send(lanAnswer(id));
  assert.equal((await pc.take('lan.answer')).peerId, id);
  assert.ok(!phone.messages.some((m) => m.type === 'revoked' || m.type.startsWith('lan.')));
  assert.ok(!second.messages.some((m) => m.type.startsWith('lan.')));
});
