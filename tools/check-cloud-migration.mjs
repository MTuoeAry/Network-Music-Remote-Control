import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mergeAuth } from '../scripts/lib/merge-auth.mjs';
import { Store } from '../apps/server/dist/store.js';
import { hashToken } from '../apps/server/dist/security/tokens.js';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, rmdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
const root = resolve('.temp/cloud-migration');
mkdirSync(root, { recursive: true });
const directory = mkdtempSync(join(root, 'run-'));
const file = join(directory, 'legacy.sqlite');
const store = new Store(file);
store.close();
const db = new Database(file, { fileMustExist: true });
try {
  const snapshot = {
    format: 1,
    exportedAt: 50,
    devices: [{ id: 'pc', name: '测试电脑', token_hash: hashToken('original'), created_at: 1 }],
    bindings: [
      {
        id: 'phone',
        device_id: 'pc',
        token_hash: hashToken('phone'),
        client_name: '测试手机',
        bound_at: 1,
        revoked_at: 20,
      },
    ],
  };
  mergeAuth(db, snapshot);
  mergeAuth(db, {
    ...snapshot,
    bindings: snapshot.bindings.map((b) => ({ ...b, revoked_at: null })),
  });
  assert.equal(
    db.prepare('SELECT revoked_at FROM bindings WHERE id=?').get('phone').revoked_at,
    20,
  );
  console.log('PASS: merging an older snapshot never restores a revoked phone');
  const disabled = {
    ...snapshot,
    devices: snapshot.devices.map((d) => ({ ...d, revoked_at: 30 })),
    bindings: snapshot.bindings.map((b) => ({
      ...b,
      id: 'new-phone',
      token_hash: hashToken('new-phone'),
      revoked_at: null,
    })),
  };
  mergeAuth(db, disabled);
  mergeAuth(db, snapshot);
  assert.notEqual(
    db.prepare('SELECT token_hash FROM devices WHERE id=?').get('pc').token_hash,
    hashToken('original'),
  );
  assert.equal(
    db.prepare('SELECT revoked_at FROM bindings WHERE id=?').get('new-phone').revoked_at,
    30,
  );
  console.log('PASS: revoked desktop credentials and its phones cannot be revived by rollback');
  const before = db.prepare('SELECT COUNT(*) n FROM devices').get().n;
  assert.throws(() =>
    mergeAuth(db, {
      ...snapshot,
      devices: [
        { ...snapshot.devices[0], id: 'temporary' },
        { ...snapshot.devices[0], token_hash: hashToken('conflict') },
      ],
    }),
  );
  assert.equal(db.prepare('SELECT COUNT(*) n FROM devices').get().n, before);
  console.log('PASS: identity conflicts atomically roll back partial migrations');

  mergeAuth(db, {
    format: 1,
    exportedAt: 60,
    devices: ['selected', 'historical'].map((id) => ({
      id, name: id, token_hash: hashToken(id + '-credential'), created_at: 1,
    })),
    bindings: ['selected', 'historical'].map((id) => ({
      id: id + '-phone', device_id: id, token_hash: hashToken(id + '-phone'),
      client_name: id, bound_at: 1, revoked_at: null,
    })),
  });
  const configFile = join(directory, 'config.json');
  const exportFile = join(directory, 'export.json');
  const exportLocal = (...selection) => spawnSync(process.execPath, [
    'scripts/cloud-admin.mjs', 'export-local', '--database', file, '--out', exportFile, ...selection,
  ], { encoding: 'utf8' });
  assert.notEqual(exportLocal().status, 0);
  assert.notEqual(exportLocal('--device', '').status, 0);
  writeFileSync(configFile, 'null');
  assert.notEqual(exportLocal('--config', configFile).status, 0);
  writeFileSync(configFile, JSON.stringify({ DeviceId: 'selected', DeviceToken: 'wrong' }));
  assert.notEqual(exportLocal('--config', configFile).status, 0);
  writeFileSync(configFile, JSON.stringify({ DeviceId: 'selected', DeviceToken: 'selected-credential' }));
  const selected = exportLocal('--config', configFile);
  assert.equal(selected.status, 0, selected.stderr);
  const exported = JSON.parse(readFileSync(exportFile, 'utf8'));
  assert.deepEqual(exported.devices.map((d) => d.id), ['selected']);
  assert.deepEqual(exported.bindings.map((b) => b.id), ['selected-phone']);
  assert.ok(!readFileSync(exportFile, 'utf8').includes('selected-credential'));
  rmSync(exportFile);
  const named = exportLocal('--device', 'selected');
  assert.equal(named.status, 0, named.stderr);
  assert.deepEqual(JSON.parse(readFileSync(exportFile, 'utf8')).devices.map((d) => d.id), ['selected']);
  rmSync(exportFile);
  assert.notEqual(exportLocal('--device', 'missing').status, 0);
  assert.notEqual(exportLocal('--device', 'selected', '--all', 'true').status, 0);
  const all = exportLocal('--all', 'true');
  assert.equal(all.status, 0, all.stderr);
  assert.equal(JSON.parse(readFileSync(exportFile, 'utf8')).devices.length, before + 2);
  console.log('PASS: export requires explicit selection and verifies config credentials without exporting historical identities');
} finally {
  db.close();
  for (const name of ['config.json', 'export.json']) rmSync(join(directory, name), { force: true });
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
  rmdirSync(directory);
}
