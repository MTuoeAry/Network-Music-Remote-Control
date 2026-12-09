/**
 * Service Worker：缓存应用外壳，支持添加到主屏幕后快速打开。
 *
 * 策略：
 * - 导航请求（打开页面）：网络优先，失败回退缓存 —— 否则发版后用户永远看到旧界面。
 * - 带哈希的静态资源：缓存优先（内容不可变），后台不重复请求。
 * - API 与 WebSocket：永不缓存（状态必须实时，不得返回陈旧数据）。
 */

const CACHE = 'nmrc-shell-v3';
const SHELL = ['/', '/icon.svg', '/icon-180.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 状态相关请求绝不缓存
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws')) {
    return;
  }

  // Service Worker 自身不缓存，否则无法更新
  if (url.pathname === '/sw.js') return;

  // manifest 的个人启动入口包含授权，必须按当前 Cookie 实时返回，绝不进共享缓存。
  if (url.pathname === '/manifest.webmanifest') return;

  // 只处理同源请求；?server= 跨源资源交给浏览器
  if (url.origin !== self.location.origin) return;

  // 导航请求：网络优先，离线或入口异常时回退外壳
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(CACHE).then((cache) => cache.put('/', copy));
            return response;
          }
          // 隧道没连上时 Cloudflare 返回 1033（HTTP 530）或 502 的错误页。
          // 直接展示会让用户以为「链接打不开」，也看不到应用自己的重试状态。
          // 回退到已缓存的外壳，让应用显示「连不上中转服务，正在重试」，
          // 隧道恢复后由 RemoteClient 自动重连，无需刷新或重新扫码。
          if (response.status >= 500) {
            return caches.match('/').then((cached) => cached ?? response);
          }
          return response;
        })
        .catch(() => caches.match('/').then((cached) => cached ?? Response.error())),
    );
    return;
  }

  // 带内容哈希的构建产物：缓存优先
  const isImmutableAsset = url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icon');

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached && isImmutableAsset) return cached;

      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached ?? Response.error());

      return cached ?? network;
    }),
  );
});
