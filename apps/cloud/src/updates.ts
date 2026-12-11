import { json, HttpError } from './security';
import type { Env } from './index';

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const DOWNLOAD_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);

async function github(url: string, env: Env, binary = false): Promise<Response> {
  for (let count = 0; count < 4; count++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || !DOWNLOAD_HOSTS.has(target.hostname))
      throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '更新来源不正确');
    const headers = new Headers({
      'User-Agent': 'Orange-Remote',
      Accept: binary ? 'application/octet-stream' : 'application/vnd.github+json',
    });
    // Never forward a GitHub token to a redirected asset host.
    if (target.hostname === 'api.github.com' && env.GITHUB_RELEASE_TOKEN)
      headers.set('Authorization', 'Bearer ' + env.GITHUB_RELEASE_TOKEN);
    const response = await fetch(target, { headers, redirect: 'manual' });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = response.headers.get('Location');
      if (!next) break;
      await response.body?.cancel();
      url = new URL(next, target).href;
      continue;
    }
    if (!response.ok) {
      let reason = '';
      if (response.status === 403) {
        const detail = await boundedJson(response, 8192).catch(() => null);
        const message = typeof detail?.message === 'string' ? detail.message.toLowerCase() : '';
        if (response.headers.get('X-RateLimit-Remaining') === '0' || message.includes('rate limit'))
          reason = '，上游请求限流';
        else if (message.includes('not accessible by personal access token')) {
          reason = '，凭证未获此资源读取权限';
          // Distinguish a restricted draft from a missing repository grant.
          // Return only fixed text and status; no upstream body or token.
          if (env.RELEASE_ID && target.pathname.endsWith('/releases/' + env.RELEASE_ID)) {
            const probe = await fetch(`https://api.github.com/repos/${env.RELEASE_REPOSITORY}`, {
              headers, redirect: 'manual',
            });
            await probe.body?.cancel();
            reason += probe.ok ? '；仓库可读' : `；仓库检查 HTTP ${probe.status}`;
          }
        }
      } else await response.body?.cancel();
      const stage = target.pathname.includes('/releases/assets/') ? '更新文件' : '版本信息';
      throw new HttpError(503, 'UPDATE_NOT_AVAILABLE', `${stage}读取失败（GitHub HTTP ${response.status}${reason}）`);
    }
    return response;
  }
  throw new HttpError(503, 'UPDATE_NOT_AVAILABLE', '更新下载暂时不可用');
}
async function boundedJson(response: Response, limit: number): Promise<any> {
  if (Number(response.headers.get('Content-Length') ?? 0) > limit)
    throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '更新信息过大');
  if (!response.body) throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '更新信息为空');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0,
    result = '';
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > limit) {
        await reader.cancel();
        throw new Error();
      }
      result += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(result + decoder.decode());
  } catch {
    throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '更新信息不正确');
  } finally {
    reader.releaseLock();
  }
}
export async function updates(req: Request, env: Env, hub: DurableObjectStub): Promise<Response> {
  const url = new URL(req.url);
  if (!['/api/desktop/update', '/api/desktop/update/download'].includes(url.pathname))
    throw new HttpError(404, 'NOT_FOUND', '接口不存在');
  if (req.method !== 'GET') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
  const check = new URL('/api/internal/device-auth', req.url);
  const auth = await hub.fetch(new Request(check, { headers: req.headers }));
  if (auth.status === 401 || auth.status === 403)
    throw new HttpError(401, 'INVALID_TOKEN', '设备授权无效');
  if (!auth.ok) throw new HttpError(503, 'RELAY_UNAVAILABLE', '暂时无法校验更新授权，请稍后重试');
  const repo = env.RELEASE_REPOSITORY;
  if (!repo || !/^[-\w.]+\/[-\w.]+$/.test(repo))
    return json({ error: 'UPDATE_NOT_AVAILABLE' }, 404);
  const download = url.pathname.endsWith('/download');
  if (env.RELEASE_TAG && !/^v\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(env.RELEASE_TAG))
    throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '测试更新版本配置不正确');
  if (env.RELEASE_ID && (!env.RELEASE_TAG || !/^[1-9]\d{0,15}$/.test(env.RELEASE_ID)
      || !Number.isSafeInteger(Number(env.RELEASE_ID))))
    throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '测试更新包编号配置不正确');
  const version = url.searchParams.get('version');
  if (download && (!version || !VERSION.test(version)))
    throw new HttpError(400, 'INVALID_VERSION', '版本格式不正确');
  const requestedTag = download ? 'v' + version : env.RELEASE_TAG;
  // GitHub's by-tag endpoint exposes published releases only. An operator can
  // pin one private draft by ID, while checking its expected tag below.
  const releasePath = env.RELEASE_ID && requestedTag === env.RELEASE_TAG
    ? env.RELEASE_ID
    : requestedTag ? 'tags/' + requestedTag : 'latest';
  const release = await boundedJson(
    await github(`https://api.github.com/repos/${repo}/releases/${releasePath}`, env),
    512 * 1024,
  );
  if (!Array.isArray(release.assets))
    throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '更新资产缺失');
  const metadata = release.assets.find((a: any) => a.name === 'latest.json');
  const installer = release.assets.find((a: any) => a.name === 'Nmrc.Desktop.exe');
  if (
    !metadata ||
    !installer ||
    !Number.isSafeInteger(metadata.id) ||
    !Number.isSafeInteger(installer.id)
  )
    throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '更新资产不完整');
  const info = await boundedJson(
    await github(`https://api.github.com/repos/${repo}/releases/assets/${metadata.id}`, env, true),
    4096,
  );
  if (
    !VERSION.test(info.version) ||
    !/^\w{64}$/.test(info.sha256) ||
    !/^[a-f0-9]{64}$/i.test(info.sha256) ||
    !Number.isSafeInteger(info.sizeBytes) ||
    info.sizeBytes <= 0 ||
    info.sizeBytes > 512 * 1024 * 1024 ||
    installer.size !== info.sizeBytes ||
    (download && info.version !== version) ||
    release.tag_name !== 'v' + info.version ||
    (requestedTag && release.tag_name !== requestedTag)
  )
    throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '更新包校验信息不一致');
  if (!download)
    return json({ version: info.version, sha256: info.sha256, sizeBytes: info.sizeBytes });
  const file = await github(
    `https://api.github.com/repos/${repo}/releases/assets/${installer.id}`,
    env,
    true,
  );
  const size = file.headers.get('Content-Length');
  if (size && Number(size) !== info.sizeBytes)
    throw new HttpError(503, 'UPDATE_PACKAGE_INVALID', '更新包大小不一致');
  return new Response(file.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(info.sizeBytes),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename="Nmrc.Desktop-${info.version}.exe"`,
    },
  });
}
