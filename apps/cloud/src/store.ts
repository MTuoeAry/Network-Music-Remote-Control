import { hashToken, HttpError } from './security';

export interface Device {
  id: string;
  name: string;
  token_hash: string;
  created_at: number;
  last_seen_at: number | null;
  epoch: number;
  revoked_at: number | null;
}
export interface Binding {
  id: string;
  device_id: string;
  token_hash: string;
  client_name: string;
  bound_at: number;
  last_seen_at: number | null;
  revoked_at: number | null;
}
export interface Pair {
  code_hash: string;
  device_id: string;
  expires_at: number;
  consumed_at: number | null;
  attempts: number;
}
export interface Pending {
  id: string;
  code_hash: string;
  token_hash: string;
  client_name: string;
  verify_code: string;
  expires_at: number;
  status: string;
  binding_id: string | null;
}
export interface Receipt {
  command_id: string;
  device_id: string;
  binding_id: string;
  epoch: number;
  payload_hash: string;
  deadline: number;
  result: string | null;
  created_at: number;
}

export class CloudStore {
  constructor(public sql: SqlStorage) {
    const hasMeta =
      sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'").toArray()
        .length > 0;
    if (
      hasMeta &&
      sql.exec("SELECT value FROM meta WHERE key='schema'").toArray()[0]?.value === '1'
    )
      return;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY,name TEXT NOT NULL,token_hash TEXT NOT NULL,created_at INTEGER NOT NULL,last_seen_at INTEGER,epoch INTEGER NOT NULL DEFAULT 0,revoked_at INTEGER);
      CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY,device_id TEXT NOT NULL REFERENCES devices(id),token_hash TEXT NOT NULL UNIQUE,client_name TEXT NOT NULL,bound_at INTEGER NOT NULL,last_seen_at INTEGER,revoked_at INTEGER);
      CREATE INDEX IF NOT EXISTS bindings_device ON bindings(device_id);
      CREATE TABLE IF NOT EXISTS pairings(code_hash TEXT PRIMARY KEY,device_id TEXT NOT NULL REFERENCES devices(id),expires_at INTEGER NOT NULL,consumed_at INTEGER,attempts INTEGER NOT NULL DEFAULT 0);
      CREATE INDEX IF NOT EXISTS pair_device ON pairings(device_id);
      CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY,code_hash TEXT NOT NULL,token_hash TEXT NOT NULL UNIQUE,client_name TEXT NOT NULL,verify_code TEXT NOT NULL,expires_at INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',binding_id TEXT);
      CREATE TABLE IF NOT EXISTS receipts(command_id TEXT NOT NULL,device_id TEXT NOT NULL,binding_id TEXT NOT NULL,epoch INTEGER NOT NULL,payload_hash TEXT NOT NULL,deadline INTEGER NOT NULL,result TEXT,created_at INTEGER NOT NULL,PRIMARY KEY(device_id,command_id));
      CREATE TABLE IF NOT EXISTS covers(id TEXT NOT NULL,device_id TEXT NOT NULL,mime_type TEXT NOT NULL,data BLOB NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(device_id,id));
      CREATE TABLE IF NOT EXISTS buckets(key TEXT PRIMARY KEY,tokens REAL NOT NULL,updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    `);
    sql.exec(
      "INSERT INTO meta VALUES('schema','1') ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    );
  }
  all<T extends Record<string, SqlStorageValue>>(query: string, ...args: SqlStorageValue[]): T[] {
    return this.sql.exec<T>(query, ...args).toArray();
  }
  first<T>(query: string, ...args: SqlStorageValue[]): T | null {
    return (this.sql.exec(query, ...args).toArray()[0] as T | undefined) ?? null;
  }
  device(id: string): Device | null {
    return this.first('SELECT * FROM devices WHERE id=?', id);
  }
  binding(id: string): Binding | null {
    return this.first('SELECT * FROM bindings WHERE id=?', id);
  }
  tokenBinding(token: string): Binding | null {
    return this.first('SELECT * FROM bindings WHERE token_hash=?', hashToken(token));
  }
  touch(table: 'devices' | 'bindings', id: string, now: number): void {
    this.sql.exec(
      `UPDATE ${table} SET last_seen_at=? WHERE id=? AND (last_seen_at IS NULL OR last_seen_at<?)`,
      now,
      id,
      now - 300_000,
    );
  }
  // Persistent buckets prevent hibernation/restarts from resetting pairing and command limits.
  allow(key: string, rate: number, burst: number, now = Date.now()): boolean {
    return this.takeOrRetryAfter(key, rate, burst, now) === 0;
  }
  // Zero consumes one token. A refusal reports the remaining whole seconds
  // without resetting partial credit when someone retries early.
  takeOrRetryAfter(key: string, rate: number, burst: number, now = Date.now()): number {
    const old = this.first<{ tokens: number; updated_at: number }>(
      'SELECT tokens,updated_at FROM buckets WHERE key=?',
      key,
    );
    const tokens = Math.min(
      burst,
      (old?.tokens ?? burst) + (Math.max(0, now - (old?.updated_at ?? now)) * rate) / 1000,
    );
    if (tokens < 1) return Math.ceil((1 - tokens) / rate);
    this.sql.exec(
      'INSERT INTO buckets VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET tokens=excluded.tokens,updated_at=excluded.updated_at',
      key,
      tokens - 1,
      now,
    );
    return 0;
  }
  revoke(id: string, deviceId: string, now: number): void {
    this.sql.exec(
      'UPDATE bindings SET revoked_at=COALESCE(revoked_at,?) WHERE id=? AND device_id=?',
      now,
      id,
      deviceId,
    );
  }
  cleanup(now = Date.now()): void {
    const last = this.first<{ value: string }>("SELECT value FROM meta WHERE key='cleaned'");
    if (last && now - Number(last.value) < 300_000) return;
    this.sql.exec('DELETE FROM receipts WHERE created_at<?', now - 600_000);
    this.sql.exec('DELETE FROM pending WHERE expires_at<?', now - 600_000);
    this.sql.exec('DELETE FROM pairings WHERE expires_at<?', now - 600_000);
    this.sql.exec('DELETE FROM buckets WHERE updated_at<?', now - 3600_000);
    this.sql.exec(
      "INSERT INTO meta VALUES('cleaned',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      String(now),
    );
  }
  exportAuth(): unknown {
    return {
      format: 1,
      exportedAt: Date.now(),
      devices: this.sql
        .exec('SELECT id,name,token_hash,created_at,last_seen_at,revoked_at FROM devices')
        .toArray(),
      bindings: this.sql.exec('SELECT * FROM bindings').toArray(),
    };
  }
  importAuth(data: Record<string, unknown>): void {
    if (
      data.format !== 1 ||
      !Array.isArray(data.devices) ||
      !Array.isArray(data.bindings) ||
      data.devices.length > 100 ||
      data.bindings.length > 2000
    )
      throw new HttpError(400, 'INVALID_IMPORT', '授权导入格式不正确');
    for (const d of data.devices) {
      this.validateRecord(d, ['id', 'name', 'token_hash'], ['created_at']);
      const old = this.device(d.id);
      if (old && old.token_hash !== d.token_hash)
        throw new HttpError(409, 'IDENTITY_CONFLICT', '设备身份冲突，已停止导入');
      this.sql.exec(
        'INSERT INTO devices(id,name,token_hash,created_at,last_seen_at,revoked_at) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revoked_at=COALESCE(devices.revoked_at,excluded.revoked_at)',
        d.id,
        d.name,
        d.token_hash,
        d.created_at,
        d.last_seen_at ?? null,
        d.revoked_at ?? null,
      );
    }
    for (const b of data.bindings) {
      this.validateRecord(b, ['id', 'device_id', 'token_hash', 'client_name'], ['bound_at']);
      const old = this.binding(b.id);
      if (old && (old.token_hash !== b.token_hash || old.device_id !== b.device_id))
        throw new HttpError(409, 'IDENTITY_CONFLICT', '手机身份冲突，已停止导入');
      this.sql.exec(
        'INSERT INTO bindings VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revoked_at=COALESCE(bindings.revoked_at,excluded.revoked_at)',
        b.id,
        b.device_id,
        b.token_hash,
        b.client_name,
        b.bound_at,
        b.last_seen_at ?? null,
        b.revoked_at ?? null,
      );
    }
  }
  private validateRecord(row: any, strings: string[], times: string[]): void {
    if (
      !row ||
      strings.some((k) => typeof row[k] !== 'string' || !row[k] || row[k].length > 256) ||
      !/^[a-f0-9]{64}$/.test(row.token_hash) ||
      times.some((k) => !Number.isSafeInteger(row[k]) || row[k] < 0) ||
      ['last_seen_at', 'revoked_at'].some(
        (k) => row[k] != null && (!Number.isSafeInteger(row[k]) || row[k] < 0),
      )
    )
      throw new HttpError(400, 'INVALID_IMPORT', '授权记录不正确');
  }
}
