import { createHash } from 'node:crypto';

/** Merge into an OFFLINE legacy database. Revocations always win over backups. */
export function mergeAuth(db, snapshot) {
  if (
    snapshot?.format !== 1 ||
    !Array.isArray(snapshot.devices) ||
    !Array.isArray(snapshot.bindings) ||
    snapshot.devices.length > 100 ||
    snapshot.bindings.length > 2000
  )
    throw new Error('授权快照格式不正确');
  const validate = (row, strings, timestamp) => {
    if (
      !row ||
      strings.some((k) => typeof row[k] !== 'string' || !row[k] || row[k].length > 256) ||
      !/^[a-f0-9]{64}$/.test(row.token_hash) ||
      !Number.isSafeInteger(row[timestamp]) ||
      row[timestamp] < 0 ||
      ['revoked_at', 'last_seen_at'].some(
        (k) => row[k] != null && (!Number.isSafeInteger(row[k]) || row[k] < 0),
      )
    )
      throw new Error('授权快照记录不正确');
  };
  const disabled = new Map();
  db.transaction(() => {
    for (const d of snapshot.devices) {
      validate(d, ['id', 'name', 'token_hash'], 'created_at');
      const tombstone = createHash('sha256')
        .update('orange-revoked-device:' + d.token_hash)
        .digest('hex');
      const previous = db.prepare('SELECT token_hash FROM devices WHERE id=?').get(d.id);
      if (previous && previous.token_hash !== d.token_hash && previous.token_hash !== tombstone)
        throw new Error('电脑身份冲突，已停止合并');
      const revoked = d.revoked_at != null || previous?.token_hash === tombstone;
      if (revoked) disabled.set(d.id, d.revoked_at ?? snapshot.exportedAt ?? Date.now());
      db.prepare(
        'INSERT INTO devices(id,name,token_hash,created_at,last_seen_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET token_hash=excluded.token_hash',
      ).run(d.id, d.name, revoked ? tombstone : d.token_hash, d.created_at, d.last_seen_at ?? null);
    }
    for (const b of snapshot.bindings) {
      validate(b, ['id', 'device_id', 'token_hash', 'client_name'], 'bound_at');
      const previous = db.prepare('SELECT token_hash,device_id FROM bindings WHERE id=?').get(b.id);
      if (previous && (previous.token_hash !== b.token_hash || previous.device_id !== b.device_id))
        throw new Error('手机身份冲突，已停止合并');
      db.prepare(
        'INSERT INTO bindings VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revoked_at=COALESCE(bindings.revoked_at,excluded.revoked_at),last_seen_at=CASE WHEN excluded.last_seen_at>COALESCE(bindings.last_seen_at,0) THEN excluded.last_seen_at ELSE bindings.last_seen_at END',
      ).run(
        b.id,
        b.device_id,
        b.token_hash,
        b.client_name,
        b.bound_at,
        b.last_seen_at ?? null,
        disabled.get(b.device_id) ?? b.revoked_at ?? null,
      );
    }
    for (const [id, when] of disabled)
      db.prepare('UPDATE bindings SET revoked_at=COALESCE(revoked_at,?) WHERE device_id=?').run(
        when,
        id,
      );
  })();
  return { devices: snapshot.devices.length, bindings: snapshot.bindings.length };
}
