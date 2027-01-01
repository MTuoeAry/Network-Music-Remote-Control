/** 已打开的遥控页会一直运行原来的脚本，接管页面的 SW 本身不会替换它。 */
export function watchShellUpdates(registration: ServiceWorkerRegistration, notify: (ready: boolean) => void) {
  const workers = navigator.serviceWorker;
  const current = new Set(Array.from(document.querySelectorAll('script[src],link[rel="stylesheet"]'),
    el => el.getAttribute('src') ?? el.getAttribute('href')));
  let revision = 0;
  const compare = async () => {
    const id = ++revision;
    try {
      // installShell 先存入口资源，最后写根页。只检查已接管页面的完整云端缓存。
      const active = workers.controller;
      if (!active || registration.installing || registration.waiting) return;
      // controllerchange 可能先于 activate 里的旧缓存清理完成。
      if (active.state === 'activating') {
        active.addEventListener('statechange', compare, { once: true });
        return;
      }
      if (active.state !== 'activated') return;
      const keys = (await caches.keys()).filter(key => key.startsWith('nmrc-cloud-'));
      if (keys.length !== 1) return;
      const cache = await caches.open(keys[0]!);
      const html = await (await cache.match('/'))?.text();
      if (!html) return;
      const assets = Array.from(html.matchAll(/(?:src|href)=["'](\/assets\/[^"'<>]+\.(?:js|css))["']/g), m => m[1]!);
      if (!assets.some(path => path.endsWith('.js'))) return;
      const changed = assets.some(path => !current.has(path));
      if (changed && !(await Promise.all(assets.map(path => cache.match(path)))).every(Boolean)) return;
      if (id === revision) notify(changed);
    } catch { /* Safari 存储受限时仍允许正常遥控。 */ }
  };

  workers.addEventListener('controllerchange', compare);
  void workers.ready.then(compare);
  let lastCheck = -Infinity;
  const resume = () => {
    if (document.hidden || !navigator.onLine || Date.now() - lastCheck < 60_000) return;
    lastCheck = Date.now();
    // 不阻塞授权恢复、连接和状态同步。新版本激活后由 controllerchange 复核。
    void registration.update().then(compare).catch(() => {});
  };
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('pageshow', event => { if (event.persisted) resume(); });
  window.addEventListener('online', resume);
}
