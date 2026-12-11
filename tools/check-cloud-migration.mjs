import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mergeAuth } from '../scripts/lib/merge-auth.mjs';
import { Store } from '../apps/server/dist/store.js';
import { hashToken } from '../apps/server/dist/security/tokens.js';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync } from 'node:fs';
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
} finally {
  db.close();
  for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true });
  rmdirSync(directory);
}
