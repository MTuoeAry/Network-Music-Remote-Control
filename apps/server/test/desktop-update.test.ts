import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { startServer, type StartedServer } from '../src/index.js';

describe('desktop update distribution', () => {
  let server: StartedServer;
  let base: string;
  let directory: string;
  const bytes = Buffer.from('test release bytes; never executed');
  const headers = { Authorization: 'Bearer device-update-token', 'X-NMRC-Device-Id': 'dev_update' };
  before(async () => {
    directory = mkdtempSync(join(tmpdir(), 'nmrc-update-'));
    mkdirSync(join(directory, '0.1.1'));
    writeFileSync(join(directory, '0.1.1', 'Nmrc.Desktop.exe'), bytes);
    const release = { version: '0.1.1', sha256: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.length };
    writeFileSync(join(directory, 'latest.json'), JSON.stringify(release));
    writeFileSync(join(directory, '0.1.1.json'), JSON.stringify(release));
    server = await startServer({ port: 0, host: '127.0.0.1', dbPath: ':memory:', publicBaseUrl: 'http://localhost', registrationToken: null,
      webRoot: null, coverCacheSize: 10, desktopReleaseRoot: directory });
    server.store.createDevice('dev_update', 'TestPC', 'device-update-token', Date.now());
    base = `http://127.0.0.1:${server.port}`;
  });
  after(async () => {
    await server.close();
    const target = resolve(directory);
    assert.ok(target.startsWith(resolve(tmpdir()) + sep) && target.includes('nmrc-update-'));
    rmSync(target, { recursive: true });
  });
  it('rejects unauthorized metadata and binary requests', async () => {
    for (const path of ['/api/desktop/update', '/api/desktop/update/download?version=0.1.1']) {
      assert.equal((await fetch(base + path)).status, 401);
      assert.equal((await fetch(base + path, { headers: { ...headers, Authorization: 'Bearer wrong' } })).status, 401);
    }
  });
  it('returns version, checksum and exact authenticated package', async () => {
    const response = await fetch(base + '/api/desktop/update', { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const release = await response.json() as { version: string; sizeBytes: number; sha256: string };
    assert.equal(release.version, '0.1.1');
    assert.equal(release.sizeBytes, bytes.length);
    const download = await fetch(base + '/api/desktop/update/download?version=0.1.1', { headers });
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);
  });
  it('rejects traversal and returns no update for missing versions', async () => {
    assert.equal((await fetch(base + '/api/desktop/update/download?version=../package.json', { headers })).status, 400);
    assert.equal((await fetch(base + '/api/desktop/update/download?version=9.9.9', { headers })).status, 404);
  });
  it('refuses inconsistent release packages', async () => {
    writeFileSync(join(directory, 'latest.json'), JSON.stringify({ version: '0.1.1', sha256: 'a'.repeat(64), sizeBytes: 999 }));
    assert.equal((await fetch(base + '/api/desktop/update', { headers })).status, 503);
  });
});
