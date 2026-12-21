import { json, HttpError, legacyExchangeAllowed } from './security';
import { updates } from './updates';
export { RelayHub } from './relay';

export interface Env {
  RELAY: DurableObjectNamespace;
  ASSETS: Fetcher;
  HUB_NAME: string;
  PUBLIC_ORIGIN?: string;
  ALLOW_LEGACY_EXCHANGE?: string;
  LEGACY_EXCHANGE_UNTIL?: string;
  MAINTENANCE_ENABLED?: string;
  MAINTENANCE_TOKEN?: string;
  SELF_ENROLLMENT_ENABLED?: string;
  RELEASE_REPOSITORY?: string;
  RELEASE_TAG?: string;
  RELEASE_ID?: string;
  GITHUB_RELEASE_TOKEN?: string;
}
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(req.url);
      const origin = env.PUBLIC_ORIGIN ?? url.origin;
      if (url.pathname.startsWith('/api/') || url.pathname === '/ws') {
        // Native clients authenticate with headers; browser requests require an
        // exact same-origin check. Never forward credentials to a supplied URL.
        const browserOrigin = req.headers.get('Origin');
        if (browserOrigin && browserOrigin !== origin)
          throw new HttpError(403, 'ORIGIN_DENIED', '请求来源不受信任');
        if (
          (!['GET', 'HEAD'].includes(req.method) || url.pathname === '/ws') &&
          !req.headers.has('Authorization') &&
          browserOrigin !== origin
        )
          throw new HttpError(403, 'ORIGIN_DENIED', '请求来源不受信任');
        if (url.pathname === '/api/health')
          return json({ ok: true, time: Date.now(), publicBaseUrl: origin, cloudVersion: 1 });
        if (url.pathname.startsWith('/api/internal/'))
          throw new HttpError(404, 'NOT_FOUND', '接口不存在');
        // Enforce the current switch here even if a hibernating DO has older vars.
        if (url.pathname === '/api/device/register' && env.SELF_ENROLLMENT_ENABLED !== 'true')
          throw new HttpError(404, 'NOT_FOUND', '接口不存在');
        // Deferred DO updates can retain an older env while sockets are active.
        // Enforce the current kill switch before contacting that instance.
        if (url.pathname.startsWith('/api/admin/') && env.MAINTENANCE_ENABLED !== 'true')
          throw new HttpError(404, 'NOT_FOUND', '接口不存在');
        if (url.pathname === '/api/session' && req.method === 'POST' && !legacyExchangeAllowed(env))
          throw new HttpError(403, 'MIGRATION_DISABLED', '授权迁移窗口已关闭');
        const stub = env.RELAY.get(env.RELAY.idFromName(env.HUB_NAME), { locationHint: 'apac' });
        if (url.pathname.startsWith('/api/desktop/update')) return await updates(req, env, stub);
        // A trusted header, overwritten here, supplies the request origin to the DO.
        const headers = new Headers(req.headers);
        headers.set('X-Orange-Origin', origin);
        return await stub.fetch(new Request(req, { headers }));
      }
      const response = await env.ASSETS.fetch(req);
      return response;
    } catch (e) {
      return e instanceof HttpError
        ? json({ error: e.code, message: e.message }, e.status)
        : json({ error: 'RELAY_UNAVAILABLE', message: '云端中转暂时不可用，请稍后重试' }, 503);
    }
  },
} satisfies ExportedHandler<Env>;
