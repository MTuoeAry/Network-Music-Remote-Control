/**
 * 服务端入口：HTTP 接口 + WebSocket 升级。
 *
 * HTTP 接口：
 * - POST /api/device/register  桌面端首次安装时注册设备，返回长期凭证
 * - POST /api/binding/persist  移动端请求把绑定凭证备份到服务端写 Cookie
 * - GET  /api/cover/:id        读取封面（内容寻址，可长期缓存）
 * - GET  /api/health           健康检查
 *
 * WebSocket：
 * - GET /ws  升级为 WebSocket，由 Hub 接管
 *
 * 安全约定：
 * - 不提供任何任意命令执行接口。
 * - 设备注册接口仅在未启用令牌保护时可用（默认开发模式），生产环境必须设置
 *   NMRC_REGISTRATION_TOKEN，否则拒绝注册。
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { WebSocketServer } from 'ws';

import { WS_SUBPROTOCOL } from '@nmrc/protocol';

import { Hub } from './hub.js';
import { Store } from './store.js';
import { hashToken } from './security/tokens.js';
import { serveDesktopUpdate } from './desktop-updates.js';
import { cloudCookie, cloudSession } from './cloud-compat.js';

export interface ServerConfig {
  port: number;
  host: string;
  dbPath: string;
  /** 扫码后移动端打开的基础 URL。 */
  publicBaseUrl: string;
  /** 设备注册令牌。为空时拒绝注册（生产环境必须配置）。 */
  registrationToken: string | null;
  /** 封面缓存条数上限。 */
  coverCacheSize: number;
  /** 移动端 PWA 静态文件目录。为空时不托管静态文件。 */
  webRoot: string | null;
  desktopReleaseRoot?: string | null;
}

export function loadConfig(): ServerConfig {
  const port = Number.parseInt(process.env['NMRC_PORT'] ?? '8787', 10);
  const host = process.env['NMRC_HOST'] ?? '127.0.0.1';
  const publicBaseUrl = process.env['NMRC_PUBLIC_BASE_URL'] ?? `http://localhost:${port}`;
  const registrationToken = process.env['NMRC_REGISTRATION_TOKEN'] ?? null;

  return {
    port,
    host,
    dbPath: process.env['NMRC_DB_PATH'] ?? './data/nmrc.sqlite',
    publicBaseUrl,
    registrationToken,
    coverCacheSize: Number.parseInt(process.env['NMRC_COVER_CACHE'] ?? '200', 10),
    webRoot: process.env['NMRC_WEB_ROOT'] ?? null,
    desktopReleaseRoot: process.env['NMRC_DESKTOP_RELEASE_ROOT'] ?? resolve(dirname(fileURLToPath(import.meta.url)), '../../../artifacts/desktop-release'),
  };
}

const MAX_BODY_BYTES = 8 * 1024;

/** 绑定凭证备份 Cookie（名字需与移动端 storage.ts 保持一致）。 */
const BINDING_COOKIE = 'nmrc_binding';
const DEVICE_COOKIE = 'nmrc_device';

/** 备份 Cookie 有效期：一年。 */
const BINDING_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/** 静态文件 MIME 映射。 */
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * 尝试以静态文件响应请求。
 * 含路径穿越防护：解析后的路径必须位于 webRoot 之内。
 * 返回 true 表示已处理该请求。
 */
function tryServeStatic(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  webRoot: string,
): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;

  const root = resolve(webRoot);
  // 根路径映射到 index.html；其余按相对路径解析
  const relative = path === '/' ? 'index.html' : path.replace(/^\/+/, '');
  const target = resolve(join(root, normalize(relative)));

  // 防止 ../ 穿越到 webRoot 之外
  if (target !== root && !target.startsWith(root + sep)) return false;

  let filePath = target;
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    // SPA 回退：未知路径返回 index.html，由前端路由处理
    filePath = join(root, 'index.html');
    if (!existsSync(filePath)) return false;
  }

  const stat = statSync(filePath);
  const mime = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
  const isHashedAsset = /\/assets\//.test(filePath.replace(/\\/g, '/'));

  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': stat.size,
    // 带内容哈希的构建产物可长期缓存；入口文件需每次校验
    'Cache-Control': isHashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });

  if (req.method === 'HEAD') {
    res.end();
    return true;
  }

  createReadStream(filePath).pipe(res);
  return true;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

/** 读取并限制请求体大小。 */
async function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}

export interface StartedServer {
  hub: Hub;
  store: Store;
  port: number;
  close: () => Promise<void>;
}

export async function startServer(config: ServerConfig): Promise<StartedServer> {
  const store = new Store(config.dbPath);
  const hub = new Hub({ store, publicBaseUrl: config.publicBaseUrl });

  const server = createServer((req, res) => {
    void handleHttp(req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'INTERNAL_ERROR' });
    });
  });

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const path = url.pathname;
    if (path === '/api/session') { await cloudSession(req, res, store, hub, config.publicBaseUrl, readBody); return; }
    if (serveDesktopUpdate(req, res, url, store, config.desktopReleaseRoot ?? null)) return;

    // 将已授权手机的恢复入口写入安装信息，使主屏幕首次打开、存储丢失时
    // 都可用原授权握手。fragment 不进入 HTTP 请求；撤销后仍然拒绝该令牌。
    if ((req.method === 'GET' || req.method === 'HEAD') && path === '/manifest.webmanifest' && config.webRoot) {
      const manifest = JSON.parse(readFileSync(join(config.webRoot, 'manifest.webmanifest'), 'utf8'));
      let token: string | null = null;
      try {
        const raw = (req.headers.cookie ?? '').split(';').map((s) => s.trim())
          .find((s) => s.startsWith(`${BINDING_COOKIE}=`));
        token = raw ? decodeURIComponent(raw.slice(BINDING_COOKIE.length + 1)) : null;
      } catch { /* 格式错误的 Cookie 按未绑定处理 */ }
      const binding = token ? store.getBindingByTokenHash(hashToken(token)) : null;
      const payload = JSON.stringify({
        ...manifest,
        id: '/',
        start_url: binding && binding.revokedAt === null ? `/#access=${encodeURIComponent(token!)}` : '/',
      });
      res.writeHead(200, {
        'Content-Type': 'application/manifest+json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'private, no-store',
        'Vary': 'Cookie',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : payload);
      return;
    }

    if (req.method === 'GET' && path === '/api/health') {
      // publicBaseUrl 让桌面端能自己探测「手机入口」是否可达：
      // 桌面端连的是 127.0.0.1，隧道断开时它仍显示已连接，用户看不出手机为什么打不开。
      sendJson(res, 200, { ok: true, time: Date.now(), publicBaseUrl: config.publicBaseUrl });
      return;
    }

    if (req.method === 'POST' && path === '/api/device/register') {
      if (!config.registrationToken) {
        // 未配置注册令牌时拒绝注册，避免任意方创建设备
        sendJson(res, 403, { error: 'REGISTRATION_DISABLED' });
        return;
      }
      const auth = req.headers.authorization ?? '';
      const expected = `Bearer ${config.registrationToken}`;
      if (auth !== expected) {
        sendJson(res, 401, { error: 'UNAUTHORIZED' });
        return;
      }

      const raw = await readBody(req);
      if (raw === null) {
        sendJson(res, 413, { error: 'BODY_TOO_LARGE' });
        return;
      }
      let deviceName = 'Windows 电脑';
      try {
        const parsed = JSON.parse(raw) as { deviceName?: unknown };
        if (typeof parsed.deviceName === 'string' && parsed.deviceName.length <= 64) {
          deviceName = parsed.deviceName;
        }
      } catch {
        sendJson(res, 400, { error: 'INVALID_BODY' });
        return;
      }

      const credentials = hub.registerDevice(deviceName);
      sendJson(res, 201, credentials);
      return;
    }

    // 绑定凭证备份：把令牌写进由服务端设置的 Cookie。
    //
    // 为什么需要：移动端原本只把令牌存在 localStorage，iOS 主屏幕独立窗口的
    // localStorage 被系统回收后会直接掉回绑定页（真机反馈：飞行模式后再打开要重绑）。
    // 服务端写的 Cookie 不属于「脚本可写存储」，不受 ITP 7 天上限约束，
    // 且与 localStorage 相互独立，可以作为第二份凭证来源。
    //
    // 安全说明：该 Cookie 不参与任何鉴权——服务端只认 WebSocket 握手里显式提交的令牌，
    // 因此不会扩大 CSRF 面；它只是给客户端自己读的一份备份。
    if (req.method === 'POST' && path === '/api/binding/persist') {
      req.resume(); // 不需要请求体，直接排空

      const auth = req.headers.authorization ?? '';
      const token = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim();
      if (!token) {
        sendJson(res, 401, { error: 'UNAUTHORIZED' });
        return;
      }

      const binding = store.getBindingByTokenHash(hashToken(token));
      if (!binding || binding.revokedAt !== null) {
        sendJson(res, 401, { error: 'BINDING_INVALID' });
        return;
      }

      const device = store.getDevice(binding.deviceId);
      const rawProto = req.headers['x-forwarded-proto'];
      const protoFirst = Array.isArray(rawProto) ? rawProto[0] : rawProto;
      const forwardedProto = (protoFirst ?? '').split(',')[0]?.trim() ?? '';
      // 隧道转发到本地时是 http，但对外是 https；以对外地址为准决定是否加 Secure
      const secure = forwardedProto === 'https' || config.publicBaseUrl.startsWith('https://');
      const attrs = `Path=/; Max-Age=${BINDING_COOKIE_MAX_AGE}; SameSite=Lax${secure ? '; Secure' : ''}`;

      res.writeHead(204, {
        'Set-Cookie': [
          `${BINDING_COOKIE}=${encodeURIComponent(token)}; ${attrs}`,
          `${DEVICE_COOKIE}=${encodeURIComponent(device?.name ?? '我的电脑')}; ${attrs}`,
        ],
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end();
      return;
    }

    const coverMatch = /^\/api\/cover\/([A-Za-z0-9_-]{1,128})$/.exec(path);
    if (req.method === 'GET' && coverMatch) {
      const cover = store.getCover(coverMatch[1]!);
      if (!cover) {
        sendJson(res, 404, { error: 'NOT_FOUND' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': cover.mimeType,
        'Content-Length': cover.data.length,
        // 内容寻址：同一 ID 永不改变内容，可长期缓存
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(cover.data);
      return;
    }

    // 托管移动端 PWA 静态文件（含 SPA 回退）
    if (config.webRoot && tryServeStatic(req, res, path, config.webRoot)) {
      return;
    }

    sendJson(res, 404, { error: 'NOT_FOUND' });
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    handleProtocols: (protocols) => (protocols.has(WS_SUBPROTOCOL) ? WS_SUBPROTOCOL : false),
  });

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      hub.attach(ws, cloudCookie(req, config.publicBaseUrl));
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(config.port, config.host, () => resolve());
  });

  const address = server.address();
  const actualPort = typeof address === 'object' && address !== null ? address.port : config.port;

  const coverPruneTimer = setInterval(() => {
    store.pruneCovers(config.coverCacheSize);
  }, 10 * 60_000);
  coverPruneTimer.unref?.();

  return {
    hub,
    store,
    port: actualPort,
    close: async () => {
      clearInterval(coverPruneTimer);
      hub.shutdown();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    },
  };
}

// 直接运行时启动服务。
//
// 判断方式必须是「路径 → file URL 再比较」：
// import.meta.url 会把空格等字符做百分号编码（%20），
// 若直接用 endsWith(argv[1]) 比较，仓库路径含空格时判断恒为 false，
// 表现为进程启动后什么都不做、以 0 静默退出。
const entryArg = process.argv[1];
const isMain = entryArg !== undefined && pathToFileURL(entryArg).href === import.meta.url;
if (isMain) {
  const config = loadConfig();
  startServer(config)
    .then((started) => {
      process.stdout.write(
        `NMRC server listening on http://${config.host}:${started.port}\n` +
          `Public base URL: ${config.publicBaseUrl}\n` +
          `Registration: ${config.registrationToken ? 'enabled' : 'DISABLED (set NMRC_REGISTRATION_TOKEN)'}\n`,
      );
    })
    .catch((err: unknown) => {
      process.stderr.write(`Failed to start server: ${String(err)}\n`);
      process.exitCode = 1;
    });
}

export { randomUUID };
