/**
 * Service Worker：缓存应用外壳，支持添加到主屏幕后快速打开。
 *
 * 策略：
 * - 导航请求（打开页面）：限时网络优先，2 秒未完成先显示缓存；后台仍可更新外壳。
 * - 带哈希的静态资源：缓存优先（内容不可变），后台不重复请求。
 * - API 与 WebSocket：永不缓存（状态必须实时，不得返回陈旧数据）。
 */

const CACHE = 'nmrc-shell-v4';
const SHELL = ['/', '/icon.svg', '/icon-180.png', '/brand.svg'];
const SHELL_WAIT_MS = 2000;
const NAVIGATION_TIMEOUT_MS = 8000;

async function cachedShell() {
  try { return await caches.match('/'); }
  catch { return undefined; } // 缓存被清理或存储受限时仍走有时限的网络请求。
}

function unavailablePage() {
  // 不包含凭证、播放器信息或虚构在线状态；重试保留当前地址的 query 和 fragment。
  return new Response(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="dark light"><title>Orange Remote · 音乐遥控</title>
<style>*{box-sizing:border-box}body{font:15px/1.7 -apple-system,system-ui,sans-serif;background:#f6f8f6;color:#17241c;max-width:460px;margin:0 auto;padding:calc(env(safe-area-inset-top,0px) + 24px) max(24px,env(safe-area-inset-right,0px)) calc(env(safe-area-inset-bottom,0px) + 24px) max(24px,env(safe-area-inset-left,0px))}header{font-weight:600}main{margin-top:14vh;margin-top:14dvh}svg{display:block;width:40px;height:40px;margin-bottom:24px;color:#20794b}h1{font-size:26px;line-height:1.4;letter-spacing:-.03em}p{color:#57665c;margin:12px 0 28px}button{line-height:1.4;font-family:inherit;font-size:15px;font-weight:600;width:100%;min-height:52px;border:0;border-radius:16px;background:#20794b;color:white;padding:12px 18px;cursor:pointer}button:focus-visible{outline:2px solid #20794b;outline-offset:4px}@media(prefers-color-scheme:dark){body{background:#101411;color:#f2f5f3}p{color:#a4b0a8}svg{color:#63d69d}button{background:#63d69d;color:#10251a}}</style>
<header>Orange Remote</header><main data-offline-shell><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/></svg><h1>暂时无法打开音乐遥控</h1><p>当前连接暂时不可用。请检查网络后重试，已有绑定会保留。</p><button id="retry" type="button">重试连接</button></main>
<script>document.getElementById('retry').addEventListener('click',function(){location.reload()})</script></html>`, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function storeShell(cache, response, signal) {
  const html = await response.clone().text();
  // 仅收集构建入口直接引用的同源 JS/CSS；不预取封面、API 或懒加载扫码库。
  const assets = [...new Set([...html.matchAll(/(?:src|href)\s*=\s*["'](\/assets\/[^"'<>]+)["']/g)]
    .map((match) => new URL(match[1], self.location.origin))
    .filter((url) => url.origin === self.location.origin && url.pathname.startsWith('/assets/')
      && /\.(js|css)$/.test(url.pathname) && !url.search && !url.hash)
    .map((url) => url.href))];
  const ready = await Promise.all(assets.map(async (url) => {
    if (await cache.match(url).catch(() => undefined)) return true;
    const asset = await fetch(url, { signal });
    if (!asset.ok) throw new Error('Shell asset unavailable');
    try { await cache.put(url, asset); return true; }
    catch { return false; }
  }));
  if (signal.aborted) throw new Error('Shell request timed out');
  if (ready.some((value) => !value)) return false;
  try { await cache.put('/', response.clone()); return true; }
  catch { return false; }
}

async function installShell() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  try {
    const cache = await caches.open(CACHE);
    const response = await fetch('/', { signal: controller.signal, cache: 'reload' });
    if (!response.ok || !response.headers.get('Content-Type')?.includes('text/html')) throw new Error('Shell unavailable');
    if (!await storeShell(cache, response, controller.signal)) throw new Error('Shell cache unavailable');
    await Promise.all(SHELL.filter((url) => url !== '/').map(async (url) => {
      const icon = await fetch(url, { signal: controller.signal, cache: 'reload' });
      if (!icon.ok) throw new Error('Shell icon unavailable');
      await cache.put(url, icon);
    }));
    await self.skipWaiting();
  } finally { clearTimeout(timeout); }
}

function navigate(event) {
  const controller = new AbortController();
  const hardTimeout = setTimeout(() => controller.abort(), NAVIGATION_TIMEOUT_MS);
  const network = fetch(event.request, { signal: controller.signal })
    .then(async (response) => {
      if (response.status >= 500) {
        controller.abort();
        return (await cachedShell()) ?? unavailablePage();
      }
      // headers 已到而 body 一直挂起也不能卡住导航；硬超时覆盖完整 HTML 与入口资源预取。
      const body = await response.arrayBuffer();
      const headers = new Headers(response.headers);
      // fetch 的 body 已解压，重建响应不能沿用压缩编码及压缩前的长度。
      headers.delete('Content-Encoding');
      headers.delete('Content-Length');
      const complete = new Response(body, { status: response.status, statusText: response.statusText, headers });
      if (complete.ok && complete.headers.get('Content-Type')?.includes('text/html')) {
        const cache = await caches.open(CACHE).catch(() => null);
        if (cache) await storeShell(cache, complete, controller.signal);
      }
      return complete;
    })
    .catch(async () => (await cachedShell()) ?? unavailablePage())
    .finally(() => clearTimeout(hardTimeout));

  // 同步登记，确保已经返回缓存后，慢请求仍有机会完成并刷新外壳；8 秒后中止。
  event.waitUntil(network.then(() => undefined));
  let softTimeout;
  const fallback = new Promise((resolve) => {
    softTimeout = setTimeout(async () => {
      const cached = await cachedShell();
      if (cached) resolve(cached);
      else resolve(network); // 没缓存时等到 8 秒上限，避免无限白屏。
    }, SHELL_WAIT_MS);
  });
  return Promise.race([network, fallback]).finally(() => clearTimeout(softTimeout));
}

self.addEventListener('install', (event) => {
  // 新 HTML 与入口资源都已缓存才激活，防止删除旧缓存后只剩无法启动的新外壳。
  event.waitUntil(installShell());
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

  // 导航不缓存当前请求地址（可能带绑定码）；外壳统一写入根地址。
  if (request.mode === 'navigate') {
    event.respondWith(navigate(event));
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
