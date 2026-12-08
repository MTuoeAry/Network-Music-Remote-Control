/**
 * SQLite 持久化层。
 *
 * 存储内容：设备、一次性绑定凭证、绑定关系（移动端授权）、封面缓存元数据。
 * 凭证一律只存 SHA-256 摘要，不存明文。
 */

import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

import { hashToken } from './security/tokens.js';

export interface DeviceRecord {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
}

export interface BindingRecord {
  id: string;
  deviceId: string;
  clientName: string;
  boundAt: number;
  lastSeenAt: number | null;
  revokedAt: number | null;
}

export interface PairingRecord {
  codeHash: string;
  deviceId: string;
  expiresAt: number;
  consumedAt: number | null;
}

export interface CoverRecord {
  id: string;
  mimeType: string;
  size: number;
  createdAt: number;
}

export class Store {
  private readonly db: Database.Database;

  constructor(path: string) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true });
    }
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        token_hash    TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        last_seen_at  INTEGER
      );

      CREATE TABLE IF NOT EXISTS pairings (
        code_hash     TEXT PRIMARY KEY,
        device_id     TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        expires_at    INTEGER NOT NULL,
        consumed_at   INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_pairings_device ON pairings(device_id);

      CREATE TABLE IF NOT EXISTS bindings (
        id            TEXT PRIMARY KEY,
        device_id     TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        token_hash    TEXT NOT NULL,
        client_name   TEXT NOT NULL,
        bound_at      INTEGER NOT NULL,
        last_seen_at  INTEGER,
        revoked_at    INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_bindings_device ON bindings(device_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_bindings_token ON bindings(token_hash);

      CREATE TABLE IF NOT EXISTS covers (
        id            TEXT PRIMARY KEY,
        device_id     TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        mime_type     TEXT NOT NULL,
        data          BLOB NOT NULL,
        size          INTEGER NOT NULL,
        created_at    INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_covers_created ON covers(created_at);
    `);
  }

  // ---------------- 设备 ----------------

  /** 注册新设备，返回明文 deviceToken（仅此一次）。 */
  createDevice(id: string, name: string, token: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO devices (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)`,
      )
      .run(id, name, hashToken(token), now);
  }

  /** 按 ID 查询设备。 */
  getDevice(id: string): DeviceRecord | null {
    const row = this.db
      .prepare(`SELECT id, name, created_at, last_seen_at FROM devices WHERE id = ?`)
      .get(id) as { id: string; name: string; created_at: number; last_seen_at: number | null } | undefined;
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
    };
  }

  /** 校验设备凭证摘要。 */
  getDeviceTokenHash(id: string): string | null {
    const row = this.db.prepare(`SELECT token_hash FROM devices WHERE id = ?`).get(id) as
      | { token_hash: string }
      | undefined;
    return row?.token_hash ?? null;
  }

  /** 更新设备名称。 */
  updateDeviceName(id: string, name: string): void {
    this.db.prepare(`UPDATE devices SET name = ? WHERE id = ?`).run(name, id);
  }

  /** 记录设备最近活跃时间。 */
  touchDevice(id: string, now: number): void {
    this.db.prepare(`UPDATE devices SET last_seen_at = ? WHERE id = ?`).run(now, id);
  }

  // ---------------- 一次性绑定凭证 ----------------

  createPairing(codeHash: string, deviceId: string, expiresAt: number): void {
    this.db
      .prepare(`INSERT INTO pairings (code_hash, device_id, expires_at) VALUES (?, ?, ?)`)
      .run(codeHash, deviceId, expiresAt);
  }

  getPairing(codeHash: string): PairingRecord | null {
    const row = this.db
      .prepare(
        `SELECT code_hash, device_id, expires_at, consumed_at FROM pairings WHERE code_hash = ?`,
      )
      .get(codeHash) as
      | { code_hash: string; device_id: string; expires_at: number; consumed_at: number | null }
      | undefined;
    if (!row) return null;
    return {
      codeHash: row.code_hash,
      deviceId: row.device_id,
      expiresAt: row.expires_at,
      consumedAt: row.consumed_at,
    };
  }

  /**
   * 原子消费绑定凭证。
   * 使用条件更新确保同一凭证只能被成功消费一次（并发绑定时仅一个生效）。
   */
  consumePairing(codeHash: string, now: number): boolean {
    const result = this.db
      .prepare(
        `UPDATE pairings SET consumed_at = ?
         WHERE code_hash = ? AND consumed_at IS NULL AND (expires_at = 0 OR expires_at > ?)`,
      )
      .run(now, codeHash, now);
    return result.changes === 1;
  }

  /** 清理过期且未使用的绑定凭证。 */
  purgeExpiredPairings(now: number): number {
    const result = this.db.prepare(`DELETE FROM pairings WHERE expires_at != 0 AND expires_at <= ?`).run(now);
    return result.changes;
  }

  /** 使某设备的全部未使用绑定凭证失效（重新生成二维码时调用）。 */
  invalidatePairingsForDevice(deviceId: string, now: number): void {
    this.db
      .prepare(`UPDATE pairings SET expires_at = ? WHERE device_id = ? AND consumed_at IS NULL`)
      .run(now, deviceId);
  }

  // ---------------- 绑定关系 ----------------

  createBinding(
    id: string,
    deviceId: string,
    token: string,
    clientName: string,
    now: number,
  ): void {
    this.db
      .prepare(
        `INSERT INTO bindings (id, device_id, token_hash, client_name, bound_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(id, deviceId, hashToken(token), clientName, now);
  }

  getBinding(id: string): BindingRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, device_id, client_name, bound_at, last_seen_at, revoked_at
         FROM bindings WHERE id = ?`,
      )
      .get(id) as
      | {
          id: string;
          device_id: string;
          client_name: string;
          bound_at: number;
          last_seen_at: number | null;
          revoked_at: number | null;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      deviceId: row.device_id,
      clientName: row.client_name,
      boundAt: row.bound_at,
      lastSeenAt: row.last_seen_at,
      revokedAt: row.revoked_at,
    };
  }

  /** 按令牌摘要查询绑定，用于移动端握手鉴权。 */
  getBindingByTokenHash(tokenHash: string): BindingRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, device_id, client_name, bound_at, last_seen_at, revoked_at
         FROM bindings WHERE token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          id: string;
          device_id: string;
          client_name: string;
          bound_at: number;
          last_seen_at: number | null;
          revoked_at: number | null;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      deviceId: row.device_id,
      clientName: row.client_name,
      boundAt: row.bound_at,
      lastSeenAt: row.last_seen_at,
      revokedAt: row.revoked_at,
    };
  }

  /** 列出设备的全部有效绑定。 */
  listBindings(deviceId: string): BindingRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, device_id, client_name, bound_at, last_seen_at, revoked_at
         FROM bindings WHERE device_id = ? AND revoked_at IS NULL ORDER BY bound_at ASC`,
      )
      .all(deviceId) as Array<{
      id: string;
      device_id: string;
      client_name: string;
      bound_at: number;
      last_seen_at: number | null;
      revoked_at: number | null;
    }>;
    return rows.map((row) => ({
      id: row.id,
      deviceId: row.device_id,
      clientName: row.client_name,
      boundAt: row.bound_at,
      lastSeenAt: row.last_seen_at,
      revokedAt: row.revoked_at,
    }));
  }

  /**
   * 撤销绑定。
   * 返回 true 表示本次调用实际撤销了该绑定（幂等：重复撤销返回 false）。
   */
  revokeBinding(id: string, deviceId: string, now: number): boolean {
    const result = this.db
      .prepare(
        `UPDATE bindings SET revoked_at = ?
         WHERE id = ? AND device_id = ? AND revoked_at IS NULL`,
      )
      .run(now, id, deviceId);
    return result.changes === 1;
  }

  touchBinding(id: string, now: number): void {
    this.db.prepare(`UPDATE bindings SET last_seen_at = ? WHERE id = ?`).run(now, id);
  }

  // ---------------- 封面缓存 ----------------

  /** 写入封面。同一 ID 重复写入时保留已有数据（内容寻址，幂等）。 */
  putCover(id: string, deviceId: string, mimeType: string, data: Buffer, now: number): void {
    this.db
      .prepare(
        `INSERT INTO covers (id, device_id, mime_type, data, size, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO NOTHING`,
      )
      .run(id, deviceId, mimeType, data, data.length, now);
  }

  getCover(id: string): { mimeType: string; data: Buffer } | null {
    const row = this.db
      .prepare(`SELECT mime_type, data FROM covers WHERE id = ?`)
      .get(id) as { mime_type: string; data: Buffer } | undefined;
    if (!row) return null;
    return { mimeType: row.mime_type, data: row.data };
  }

  hasCover(id: string): boolean {
    const row = this.db.prepare(`SELECT 1 AS x FROM covers WHERE id = ?`).get(id) as
      | { x: number }
      | undefined;
    return row !== undefined;
  }

  /**
   * 清理封面缓存，保留最近写入的 maxCount 条。
   * 封面按内容寻址且体积小，采用简单淘汰策略即可。
   */
  pruneCovers(maxCount: number): number {
    const result = this.db
      .prepare(
        `DELETE FROM covers WHERE id NOT IN (
           SELECT id FROM covers ORDER BY created_at DESC LIMIT ?
         )`,
      )
      .run(maxCount);
    return result.changes;
  }

  /** 关闭数据库连接。 */
  close(): void {
    this.db.close();
  }
}
