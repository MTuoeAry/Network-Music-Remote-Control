/** Operator-only tooling. Credentials are read from environment/local secrets,
 * never CLI arguments or stdout. No production changes without an explicit gate. */
import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { resolve, dirname, sep } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const [command, ...rest] = process.argv.slice(2);
const flags = Object.fromEntries(
  Array.from({ length: rest.length / 2 }, (_, i) => [rest[i * 2], rest[i * 2 + 1]]),
);
const root = resolve(import.meta.dirname, '..');
const save = async (path, data) => {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  return target;
};
const localSecret = async () => {
  const vars = await readFile(resolve(root, 'apps/cloud/.dev.vars'), 'utf8');
  return /^MAINTENANCE_TOKEN="?([\w-]+)"?$/m.exec(vars)?.[1];
};
async function request(path, method = 'GET', data) {
  const base = new URL(flags['--url'] ?? 'http://localhost:8790');
  if (
    base.hostname === 'music.orangestar.asia' &&
    process.env.NMRC_ALLOW_PRODUCTION !== 'CONFIRMED'
  )
    throw new Error('正式环境操作已阻止；需在完成验收并获准切换后显式启用。');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !local) throw new Error('远程维护必须使用 HTTPS');
  if (base.username || base.password || base.search || base.hash)
    throw new Error('服务地址不能携带凭证或参数');
  const token = process.env.NMRC_CLOUD_ADMIN_TOKEN ?? (local ? await localSecret() : null);
  if (!token) throw new Error('缺少 NMRC_CLOUD_ADMIN_TOKEN；请使用环境变量配置，不要放入命令行。');
  const response = await fetch(new URL(path, base), {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    ...(data ? { body: JSON.stringify(data) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? '云端维护操作失败');
  return result;
}
try {
  if (command === 'init-local') {
    await writeFile(
      resolve(root, 'apps/cloud/.dev.vars'),
      `MAINTENANCE_ENABLED="true"\nMAINTENANCE_TOKEN="${randomBytes(32).toString('base64url')}"\nALLOW_LEGACY_EXCHANGE="true"\nLEGACY_EXCHANGE_UNTIL="${Date.now() + 3600_000}"\n`,
      { mode: 0o600, flag: 'wx' },
    );
    console.log('已生成仅本地开发使用的维护凭证。');
  } else if (command === 'enroll') {
    if (!flags['--out']) throw new Error('需要 --out 指定设备授权文件位置');
    try { await access(resolve(flags['--out'])); throw new Error('输出文件已存在，未签发新身份。请使用新的文件名。'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const data = await request('/api/admin/device', 'POST', {
      deviceName: flags['--name'] ?? 'Orange Remote 电脑',
    });
    const server = new URL('/ws', flags['--url'] ?? 'http://localhost:8790');
    server.protocol = server.protocol === 'https:' ? 'wss:' : 'ws:';
    const target = await save(flags['--out'], {
      ServerUrl: server.href,
      DeviceId: data.deviceId,
      DeviceToken: data.deviceToken,
      DeviceName: data.deviceName,
      AutoStart: false,
      PreferredPlayerId: 'cloudmusic.exe',
    });
    console.log('已保存独立配置：' + target);
  } else if (command === 'revoke-device') {
    if (!flags['--file']) throw new Error('需要 --file 指定该电脑的设备授权文件');
    const config = JSON.parse(await readFile(resolve(flags['--file']), 'utf8'));
    if (typeof config.DeviceId !== 'string' || !/^[A-Za-z0-9_-]{1,256}$/.test(config.DeviceId))
      throw new Error('授权文件中的电脑标识无效');
    await request('/api/admin/device/revoke', 'POST', { deviceId: config.DeviceId });
    console.log('已撤销这台电脑，相关连接不再具备控制权限。');
  } else if (command === 'export-local') {
    if (!flags['--database'] || !flags['--out'])
      throw new Error('需要 --database 与 --out；不会更改本地数据库');
    const selectors = ['--config', '--device', '--all'].filter((flag) => flags[flag] !== undefined);
    if (selectors.length !== 1 || (selectors[0] === '--all' && flags['--all'] !== 'true'))
      throw new Error('请明确选择 --config FILE、--device ID 或 --all true，避免迁移历史设备');
    if (selectors[0] !== '--all' && !flags[selectors[0]]?.trim())
      throw new Error('所选配置路径或电脑 ID 不能为空，未导出');
    let config = null;
    if (flags['--config']) {
      const text = await readFile(resolve(flags['--config']), 'utf8');
      try {
        config = JSON.parse(text);
      } catch {
        throw new Error('桌面配置格式无效，未导出');
      }
    }
    if (
      flags['--config'] &&
      (!config || typeof config.DeviceId !== 'string' || !config.DeviceId.trim() ||
        typeof config.DeviceToken !== 'string' || !config.DeviceToken)
    )
      throw new Error('桌面配置缺少有效身份，未导出');
    const deviceId = config?.DeviceId ?? flags['--device'];
    const { default: Database } = await import('better-sqlite3');
    const db = new Database(resolve(flags['--database']), { readonly: true, fileMustExist: true });
    try {
      const data = db.transaction(() => {
        const query = 'SELECT id,name,token_hash,created_at,last_seen_at,NULL revoked_at FROM devices';
        const devices = deviceId
          ? db.prepare(query + ' WHERE id=?').all(deviceId)
          : db.prepare(query).all();
        if (deviceId && devices.length !== 1) throw new Error('所选电脑不存在，未导出');
        if (
          config &&
          devices[0]?.token_hash !== createHash('sha256').update(config.DeviceToken, 'utf8').digest('hex')
        )
          throw new Error('桌面配置凭证与数据库不匹配，未导出');
        return {
          format: 1,
          exportedAt: Date.now(),
          devices,
          bindings: deviceId
            ? db.prepare('SELECT * FROM bindings WHERE device_id=?').all(deviceId)
            : db.prepare('SELECT * FROM bindings').all(),
        };
      })();
      await save(flags['--out'], data);
      console.log(
        `已一致性导出 ${data.devices.length} 台电脑、${data.bindings.length} 条授权；文件不含原始令牌。`,
      );
    } finally {
      db.close();
    }
  } else if (command === 'import') {
    if (!flags['--file']) throw new Error('需要 --file');
    await request('/api/admin/import', 'POST', JSON.parse(await readFile(flags['--file'], 'utf8')));
    console.log('授权导入成功，已撤销记录不会恢复。');
  } else if (command === 'export') {
    if (!flags['--out']) throw new Error('需要 --out');
    await save(flags['--out'], await request('/api/admin/export'));
    console.log('已保存云端授权快照。');
  } else if (command === 'merge-local') {
    if (!flags['--database'] || !flags['--file'])
      throw new Error('需要 --database 与 --file；目标数据库必须已停止服务');
    const target = resolve(flags['--database']);
    if (
      !target.startsWith(resolve(root, '.temp') + sep) &&
      process.env.NMRC_ALLOW_PRODUCTION !== 'CONFIRMED'
    )
      throw new Error('默认只允许合并到 .temp 下的回滚演练副本；正式数据库需完成验收后显式启用');
    const { default: Database } = await import('better-sqlite3');
    const { mergeAuth } = await import('./lib/merge-auth.mjs');
    const db = new Database(target, { fileMustExist: true });
    try {
      await db.backup(target + '.before-cloud-merge-' + Date.now() + '.sqlite');
      const counts = mergeAuth(db, JSON.parse(await readFile(flags['--file'], 'utf8')));
      console.log(
        `已合并 ${counts.devices} 台电脑、${counts.bindings} 条授权；保留撤销状态和一致性备份。`,
      );
    } finally {
      db.close();
    }
  } else
    throw new Error(
      '用法：cloud-admin.mjs init-local | enroll --url URL --name NAME --out FILE | revoke-device --url URL --file FILE | export-local --database FILE --config FILE --out FILE（或 --device ID / --all true） | import --url URL --file FILE | export --url URL --out FILE | merge-local --database COPY --file FILE',
    );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
