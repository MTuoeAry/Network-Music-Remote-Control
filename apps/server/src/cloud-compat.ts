/** Rollback bridge for phones migrated to HttpOnly cloud credentials.
 * Does not enable registration, change identities or create authorizations. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Store } from './store.js';
import type { Hub } from './hub.js';
import { hashToken } from './security/tokens.js';

const COOKIE = '__Host-orange_session';
export function cloudCookie(req: IncomingMessage, publicBaseUrl: string): string | undefined {
  if (req.headers.origin !== new URL(publicBaseUrl).origin) return undefined;
  return (req.headers.cookie ?? '')
    .split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(COOKIE + '='))
    ?.slice(COOKIE.length + 1);
}
export async function cloudSession(
  req: IncomingMessage,
  res: ServerResponse,
  store: Store,
  hub: Hub,
  publicBaseUrl: string,
  readBody: (req: IncomingMessage) => Promise<string | null>,
): Promise<void> {
  const respond = (status: number, data: unknown) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(JSON.stringify(data));
  };
  const origin = new URL(publicBaseUrl).origin;
  if (
    (req.headers.origin && req.headers.origin !== origin) ||
    ((req.method === 'POST' || req.method === 'DELETE') && req.headers.origin !== origin)
  ) {
    respond(403, { error: 'ORIGIN_DENIED' });
    return;
  }
  let token = (req.headers.cookie ?? '')
    .split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith(COOKIE + '='))
    ?.slice(COOKIE.length + 1);
  if (req.method === 'POST') {
    const raw = await readBody(req);
    if (raw === null) {
      respond(413, { error: 'BODY_TOO_LARGE' });
      return;
    }
    try {
      const value = JSON.parse(raw);
      if (typeof value?.bindingToken !== 'string' || value.bindingToken.length > 256)
        throw new Error();
      token = value.bindingToken;
    } catch {
      respond(400, { error: 'INVALID_BODY' });
      return;
    }
  } else if (!['GET', 'DELETE'].includes(req.method ?? '')) {
    respond(405, { error: 'METHOD_NOT_ALLOWED' });
    return;
  }
  const binding = token ? store.getBindingByTokenHash(hashToken(token)) : null;
  if (req.method === 'DELETE') {
    if (binding && binding.revokedAt === null)
      hub.revokeMobileBinding(binding.id, binding.deviceId);
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Strict`);
    respond(200, { ok: true });
    return;
  }
  if (!binding || binding.revokedAt !== null) {
    respond(401, { error: 'INVALID_TOKEN' });
    return;
  }
  const device = store.getDevice(binding.deviceId);
  if (!device) {
    respond(401, { error: 'INVALID_TOKEN' });
    return;
  }
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${token}; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Strict`,
  );
  respond(200, { bindingId: binding.id, deviceId: binding.deviceId, deviceName: device.name });
}
