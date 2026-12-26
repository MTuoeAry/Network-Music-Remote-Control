import { type CloudStore } from './store';
import { bearer, body, hashToken, safeEqualHex, text, json, HttpError } from './security';

// Personal/small-circle service: bound registration storage and issuance without
// adding accounts, invitations, third-party services or changing existing auth.
const DAILY_NEW_DEVICES = 10;
const MAX_DEVICES = 100; // Includes revoked identities so revocation tombstones survive.

export async function enrollDevice(
  req: Request, store: CloudStore, storage: DurableObjectStorage, enabled: boolean,
): Promise<Response> {
  if (!enabled || req.method !== 'POST') throw new HttpError(404, 'NOT_FOUND', '接口不存在');
  if (!store.allow('enroll:requests', 1, 20))
    throw new HttpError(429, 'RATE_LIMITED', '首次连接请求过于频繁，请稍后重试');
  const id = req.headers.get('X-Nmrc-Device-Id') ?? '';
  const token = bearer(req) ?? '';
  if (!/^dev_[a-f0-9]{32}$/.test(id) || !/^[A-Za-z0-9_-]{43}$/.test(token))
    throw new HttpError(400, 'INVALID_ENROLLMENT', '电脑身份格式不正确');
  if (req.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new HttpError(415, 'INVALID_BODY', '请求格式不正确');
  const data = await body(req, 1024);
  const name = text(data.deviceName, 64);
  const tokenHash = hashToken(token);
  const now = Date.now();

  return storage.transactionSync(() => {
    const existing = store.device(id);
    if (existing) {
      // A lost response, process exit or failed local save retries the SAME identity.
      // It must never overwrite a different secret or resurrect a revoked computer.
      if (!safeEqualHex(existing.token_hash, tokenHash))
        throw new HttpError(409, 'IDENTITY_CONFLICT', '电脑身份无法确认');
      if (existing.revoked_at !== null)
        throw new HttpError(403, 'DEVICE_REVOKED', '这台电脑的授权已撤销');
      return json({ deviceId: existing.id, deviceName: existing.name });
    }
    if (store.first('SELECT id FROM devices WHERE token_hash=?', tokenHash))
      throw new HttpError(409, 'IDENTITY_CONFLICT', '电脑身份无法确认');
    const count = store.first<{ count: number }>('SELECT COUNT(*) AS count FROM devices')!.count;
    if (count >= MAX_DEVICES)
      throw new HttpError(503, 'ENROLLMENT_CAPACITY', '新电脑连接暂不可用，请联系维护者');
    const day = new Date(now).toISOString().slice(0, 10);
    const saved = store.first<{ value: string }>("SELECT value FROM meta WHERE key='enroll:day'");
    const counter: { day: string; count: number } = saved ? JSON.parse(saved.value) : { day, count: 0 };
    const issued = counter.day === day ? counter.count : 0;
    if (issued >= DAILY_NEW_DEVICES)
      throw new HttpError(429, 'ENROLLMENT_DAILY_LIMIT', '今天的新电脑连接名额已用完，请稍后重试');
    // Cloudflare supplies this header at the edge. Do not use forwarded-for or a
    // client-selected bucket. Store a hash, not the visitor's raw address.
    const ipKey = 'enroll:ip:' + hashToken(req.headers.get('CF-Connecting-IP') ?? 'local');
    const retryAfter = store.takeOrRetryAfter(ipKey, 3 / 3600, 3, now);
    if (retryAfter > 0)
      return json({ error: 'RATE_LIMITED', message: '此网络首次连接过于频繁，请稍后重试' }, 429,
        { 'Retry-After': String(retryAfter) });
    store.sql.exec('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)',
      id, name, tokenHash, now);
    store.sql.exec("INSERT INTO meta VALUES('enroll:day',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      JSON.stringify({ day, count: issued + 1 }));
    // The secret was generated and persisted by the desktop; never return or log it.
    return json({ deviceId: id, deviceName: name }, 201);
  });
}
