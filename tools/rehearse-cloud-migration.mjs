/** Read-only source -> owned SQLite copy -> local workerd -> rollback copy.
 * No production writes, external network, player commands or credential output. */
import { build } from 'esbuild';
import { Miniflare, Log, LogLevel, convertV4MiniflareOptions } from 'miniflare';
import Database from 'better-sqlite3';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mergeAuth } from '../scripts/lib/merge-auth.mjs';

const check = (ok, message) => { if (!ok) throw new Error(message); };
const authState = (db) => db.transaction(() => ({
  devices: db.prepare('SELECT id,name,token_hash,created_at FROM devices ORDER BY id').all(),
  bindings: db.prepare('SELECT id,device_id,token_hash,client_name,bound_at,revoked_at FROM bindings ORDER BY id').all(),
}))();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function main() {
  const [sourcePath, configPath] = process.argv.slice(2);
  check(sourcePath && configPath, '需要只读源数据库和桌面配置路径；所有写入仅在 .temp 副本。');
  let config;
  try { config = JSON.parse(readFileSync(resolve(configPath), 'utf8')); }
  catch { throw new Error('桌面配置无法读取或格式无效；不输出配置正文。'); }
  check(config && typeof config.DeviceId === 'string' && config.DeviceId
    && typeof config.DeviceToken === 'string' && config.DeviceToken, '桌面身份配置无效。');
  const root = resolve('.temp/migration-rehearsal');
  mkdirSync(root, { recursive: true });
  const job = mkdtempSync(join(root, 'run-'));
  const copyPath = join(job, 'rollback.sqlite');
  const exportPath = join(job, 'selected-auth.json');
  const source = new Database(resolve(sourcePath), { readonly: true, fileMustExist: true });
  let mf;
  try {
    const before = authState(source);
    await source.backup(copyPath);
    console.log('PASS: consistent SQLite backup created from read-only running source');
    const exported = spawnSync(process.execPath, [
      'scripts/cloud-admin.mjs', 'export-local', '--database', copyPath,
      '--config', resolve(configPath), '--out', exportPath,
    ], { encoding: 'utf8' });
    check(exported.status === 0, '选定电脑的授权导出失败；未写入源数据库。');
    const snapshot = JSON.parse(readFileSync(exportPath, 'utf8'));
    check(snapshot.devices.length === 1 && snapshot.devices[0].id === config.DeviceId,
      '电脑筛选不一致。');
    const selectedBefore = before.bindings.filter((b) => b.device_id === config.DeviceId);
    const bindingIdentity = (rows) => rows.map((b) => ({
      id: b.id, device_id: b.device_id, token_hash: b.token_hash, client_name: b.client_name,
      bound_at: b.bound_at, revoked_at: b.revoked_at ?? null,
    })).sort((a, b) => a.id.localeCompare(b.id));
    check(same(bindingIdentity(snapshot.bindings), bindingIdentity(selectedBefore)),
      '导出未保留所选电脑的完整授权。');
    console.log('PASS: actual config credential verified; historical computers excluded without deleting records');

    const script = (await build({
      entryPoints: ['apps/cloud/src/index.ts'], bundle: true, write: false,
      format: 'esm', platform: 'neutral', external: ['node:*', 'cloudflare:workers'],
    })).outputFiles[0].text;
    const admin = randomBytes(32).toString('base64url');
    const origin = 'https://migration-rehearsal.test';
    mf = new Miniflare(convertV4MiniflareOptions({
      // Keep the existing test compatibility date; the official v4 adapter
      // preserves isolated test behavior without changing deployment.
      modules: true, script, compatibilityDate: '2026-07-01', compatibilityFlags: ['nodejs_compat'],
      durableObjects: { RELAY: { className: 'RelayHub', useSQLite: true } },
      bindings: { HUB_NAME: 'rehearsal', PUBLIC_ORIGIN: origin,
        MAINTENANCE_ENABLED: 'true', MAINTENANCE_TOKEN: admin },
      serviceBindings: { ASSETS: () => new Response(null, { status: 404 }) },
      outboundService: () => { throw new Error('Local rehearsal must not access external network'); },
      log: new Log(LogLevel.ERROR),
    }));
    const api = async (path, data) => {
      const response = await mf.dispatchFetch(origin + path, {
        method: data ? 'POST' : 'GET',
        headers: { Origin: origin, Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
        ...(data ? { body: JSON.stringify(data) } : {}),
      });
      check(response.ok, '本地云端授权操作失败。');
      return response.json();
    };
    await api('/api/admin/import', snapshot);
    const roundtrip = await api('/api/admin/export');
    check(roundtrip.devices.length === 1 && roundtrip.devices[0].token_hash === snapshot.devices[0].token_hash,
      '云端未保留电脑身份。');
    check(same(bindingIdentity(roundtrip.bindings), bindingIdentity(snapshot.bindings)),
      '云端未保留原手机授权及撤销记录。');
    const deviceCheck = await mf.dispatchFetch(origin + '/api/desktop/update', {
      headers: { Authorization: 'Bearer ' + config.DeviceToken, 'X-Nmrc-Device-Id': config.DeviceId },
    });
    check(deviceCheck.status === 404 && (await deviceCheck.json()).error === 'UPDATE_NOT_AVAILABLE',
      '迁移后的原电脑凭证未通过真实云端校验。');
    console.log('PASS: original device credential accepted by local cloud runtime; phone credential hashes preserved');

    const revokedAt = Date.now();
    await api('/api/admin/import', { ...roundtrip, bindings: roundtrip.bindings.map((b) => ({
      ...b, revoked_at: b.revoked_at ?? revokedAt,
    })) });
    const revoked = await api('/api/admin/export');
    const rollback = new Database(copyPath, { fileMustExist: true });
    try {
      mergeAuth(rollback, revoked);
      mergeAuth(rollback, snapshot);
      const after = authState(rollback);
      check(after.devices.length === before.devices.length
        && after.bindings.length === before.bindings.length, '回滚副本丢失历史记录。');
      check(after.bindings.filter((b) => b.device_id === config.DeviceId).every((b) => b.revoked_at != null),
        '旧快照恢复了演练中撤销的授权。');
      check(same(after.devices, before.devices), '回滚副本改变了未撤销的电脑身份。');
      check(same(after.bindings.filter((b) => b.device_id !== config.DeviceId),
        before.bindings.filter((b) => b.device_id !== config.DeviceId)), '回滚影响其他历史电脑授权。');
    } finally { rollback.close(); }
    console.log('PASS: rollback copy retains history and revocations; older snapshot cannot restore revoked phones');
    check(same(authState(source), before), '演练期间正式授权发生变化，请单独复核；本工具未写入源库。');
    writeFileSync(join(job, 'verified.json'), JSON.stringify({
      verifiedAt: new Date().toISOString(), originalDevices: before.devices.length,
      selectedDevices: snapshot.devices.length, selectedBindings: snapshot.bindings.length,
      activeSelectedBindings: snapshot.bindings.filter((b) => b.revoked_at == null).length,
      sourceAuthorizationUnchanged: true, externalNetworkUsed: false,
    }, null, 2));
    console.log('PASS: live source authorization unchanged; evidence saved in ignored .temp directory');
  } finally {
    if (mf) await mf.dispose();
    source.close();
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
