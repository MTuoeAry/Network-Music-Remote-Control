// Reuse the existing CSPRNG, hash format and constant-time comparison so legacy
// device and binding hashes can be imported without rotating working identities.
export {
  generateToken,
  generateId,
  generatePairingCode,
  hashToken,
  safeEqualHex,
} from '../../server/src/security/tokens';

export const SESSION_COOKIE = '__Host-orange_session';
export const PENDING_COOKIE = '__Host-orange_pair';
export const PAIR_TTL = 5 * 60_000;
export const LEASE_MS = 75_000;
export const CLOUD_PING = '{"type":"cloud.ping"}';
export const CLOUD_PONG = '{"type":"cloud.pong"}';

export function legacyExchangeAllowed(env: {
  ALLOW_LEGACY_EXCHANGE?: string; LEGACY_EXCHANGE_UNTIL?: string;
}): boolean {
  if (env.ALLOW_LEGACY_EXCHANGE !== 'true') return false;
  if (!env.LEGACY_EXCHANGE_UNTIL) return true; // local development compatibility
  const deadline = Number(env.LEGACY_EXCHANGE_UNTIL);
  return Number.isSafeInteger(deadline) && Date.now() < deadline;
}

export function bearer(req: Request): string | null {
  return (
    /^Bearer ([A-Za-z0-9_-]{20,256})$/.exec(req.headers.get('Authorization') ?? '')?.[1] ?? null
  );
}
export function cookie(req: Request, name: string): string | null {
  return (
    (req.headers.get('Cookie') ?? '')
      .split(';')
      .map((p) => p.trim())
      .find((p) => p.startsWith(name + '='))
      ?.slice(name.length + 1) ?? null
  );
}
export function setCookie(name: string, token: string, maxAge: number): string {
  return `${name}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}
export function json(data: unknown, status = 200, headers?: HeadersInit): Response {
  const h = new Headers(headers);
  h.set('Content-Type', 'application/json; charset=utf-8');
  h.set('Cache-Control', 'no-store');
  h.set('X-Content-Type-Options', 'nosniff');
  h.set('Referrer-Policy', 'no-referrer');
  return new Response(JSON.stringify(data), { status, headers: h });
}
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export async function body(req: Request, limit = 16_384): Promise<Record<string, unknown>> {
  if (!req.body) throw new HttpError(400, 'INVALID_BODY', '请求内容为空');
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new HttpError(413, 'BODY_TOO_LARGE', '请求内容过大');
      }
      chunks.push(part.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const result = JSON.parse(new TextDecoder().decode(bytes));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, 'INVALID_BODY', '请求格式不正确');
  } finally {
    reader.releaseLock();
  }
}
export function text(value: unknown, max = 128): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new HttpError(400, 'INVALID_BODY', '字段格式不正确');
  return value.trim();
}
