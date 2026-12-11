/**
 * 绑定凭证持久化。
 *
 * 需求明确指出：微信内扫码打开网页与系统浏览器「添加到主屏幕 PWA」之间存在
 * 本地存储沙盒隔离（尤其 iOS Safari），可能导致凭证丢失。
 *
 * 处理策略：
 * - 主屏幕个人入口携带可撤销的恢复信息；两份本地存储为空也可恢复原授权。
 * - 主存储用 localStorage（同一浏览器上下文内持久化）。
 * - 备份用 Cookie：localStorage 被系统回收时（真机出现过：iOS 主屏幕独立窗口
 *   飞行模式后再打开，直接掉回绑定页）自动从 Cookie 恢复，不需要重新扫码。
 *   Cookie 由服务端通过 Set-Cookie 写入（见 POST /api/binding/persist），
 *   不属于「脚本可写存储」，不受 iOS ITP 7 天上限约束。
 * - 检测到处于微信内置浏览器时，提示用户跳转系统浏览器完成绑定，
 *   避免凭证留在微信沙盒中导致后续打开 PWA 时丢失。
 * - 绑定成功后立即写入并回读校验，确认落盘成功。
 *
 * 安全说明：Cookie 只是客户端自己读取的备份，服务端鉴权只认 WebSocket 握手里
 * 显式提交的令牌，因此不引入 CSRF 面。
 */

const TOKEN_KEY = 'nmrc.bindingToken';
const DEVICE_KEY = 'nmrc.deviceName';

/** Cookie 备份的键名，需与服务端 index.ts 保持一致。 */
const TOKEN_COOKIE = 'nmrc_binding';
const DEVICE_COOKIE = 'nmrc_device';

/** Cookie 有效期：一年（与服务端一致）。 */
const COOKIE_MAX_AGE = 365 * 24 * 60 * 60;
let cloudStorage = false;
let cloudBinding: Binding | null = null;
export function enableCloudStorage(): void { cloudStorage = true; }
/** Only a non-secret marker is stored in script-readable storage. The actual
 * cloud credential lives in the server-set HttpOnly cookie. */
export function saveCloudBinding(deviceName: string): void {
  cloudBinding = { token: '@cookie', deviceName };
  try { localStorage.setItem(TOKEN_KEY, '@cookie'); localStorage.setItem(DEVICE_KEY, deviceName); } catch {}
  deleteCookie(TOKEN_COOKIE);
  deleteCookie(DEVICE_COOKIE);
  rememberLaunchToken(null);
}

/** 个人入口的授权放在 URL fragment，不随 HTTP 请求或 Referer 发给服务器。 */
function launchToken(): string | null {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('access');
  return token && /^[A-Za-z0-9_-]{20,256}$/.test(token) ? token : null;
}

function rememberLaunchToken(token: string | null): void {
  try {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    if (token) {
      fragment.set('access', token);
      url.searchParams.delete('pair');
    } else {
      fragment.delete('access');
    }
    url.hash = fragment.toString();
    if (url.href !== window.location.href) window.history.replaceState({}, '', url.href);
  } catch {
    // 受限环境仍可用 Cookie / localStorage。
  }
}

/** 绑定凭证。 */
export interface Binding {
  token: string;
  deviceName: string;
}

/** 迁移时独立读取所有旧来源；新标记或过期图标不能遮住仍有效的备份。 */
export function legacyBindingTokens(): string[] {
  let stored: string | null = null;
  try { stored = localStorage.getItem(TOKEN_KEY); } catch {}
  return [...new Set([launchToken(), stored, readCookie(TOKEN_COOKIE)]
    .filter((token): token is string => !!token && /^[A-Za-z0-9_-]{20,256}$/.test(token)))];
}

// ---------------- Cookie 读写 ----------------

/** 读取 Cookie；不存在或解析失败时返回 null。 */
function readCookie(name: string): string | null {
  try {
    for (const part of document.cookie.split(';')) {
      const trimmed = part.trim();
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      if (trimmed.slice(0, eq) !== name) continue;
      const raw = trimmed.slice(eq + 1);
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  } catch {
    // 某些受限环境访问 document.cookie 会抛错
  }
  return null;
}

/** 写入 Cookie（脚本写入，仅作兜底；权威备份由服务端 Set-Cookie 写入）。 */
function writeCookie(name: string, value: string): void {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
  } catch {
    // 忽略：写不进去不影响主流程
  }
}

/** 删除 Cookie。 */
function deleteCookie(name: string): void {
  try {
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`;
  } catch {
    // 忽略
  }
}

// ---------------- 环境探测 ----------------

/** 是否处于微信内置浏览器。 */
export function isWeChatInApp(): boolean {
  return /MicroMessenger/i.test(navigator.userAgent);
}

/** 是否已添加到主屏幕（独立模式运行）。 */
export function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    // iOS Safari 使用私有属性
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

/** 是否 iOS（含 iPadOS）。主屏幕添加到 iOS 才需要手动引导。 */
export function isIOS(): boolean {
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  // iPadOS 13+ 默认使用桌面 UA，用触摸点区分
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}

// ---------------- 绑定凭证 ----------------

/**
 * 读取已保存的绑定凭证。
 *
 * 顺序：主屏幕个人入口 → localStorage → Cookie。
 * 只有 localStorage 丢失、Cookie 还在时才走恢复分支，并顺手把凭证写回 localStorage，
 * 这样后续判断（是否已绑定、是否需要重新握手）都基于同一份数据。
 */
export function loadBinding(): Binding | null {
  if (cloudStorage && cloudBinding) return cloudBinding;
  let token: string | null = null;
  let deviceName: string | null = null;

  try {
    token = localStorage.getItem(TOKEN_KEY);
    deviceName = localStorage.getItem(DEVICE_KEY);
  } catch {
    // 隐私模式下 localStorage 可能不可用
  }

  // 主屏幕图标携带自己的恢复入口：即使新容器里两份存储都为空也能恢复。
  // 它仍须通过服务端令牌校验，已撤销的入口不会重新创建设备授权。
  if (cloudStorage && token === '@cookie') return { token, deviceName: deviceName ?? '我的电脑' };
  const fromLaunch = launchToken();
  if (fromLaunch) {
    deviceName ??= readCookie(DEVICE_COOKIE) ?? '我的电脑';
    try {
      localStorage.setItem(TOKEN_KEY, fromLaunch);
      localStorage.setItem(DEVICE_KEY, deviceName);
    } catch { /* 当前会话仍可从个人入口读取授权 */ }
    return { token: fromLaunch, deviceName };
  }

  if (token) return { token, deviceName: deviceName ?? '我的电脑' };

  const cookieToken = readCookie(TOKEN_COOKIE);
  if (!cookieToken) return null;

  const cookieName = readCookie(DEVICE_COOKIE) ?? '我的电脑';
  try {
    localStorage.setItem(TOKEN_KEY, cookieToken);
    localStorage.setItem(DEVICE_KEY, cookieName);
  } catch {
    // 写不回去也不影响本次会话：Cookie 仍然可读
  }
  return { token: cookieToken, deviceName: cookieName };
}

/**
 * 保存绑定凭证。
 * 返回是否成功落盘；失败时调用方应提示用户（可能处于无痕模式或存储受限）。
 * localStorage 与 Cookie 任一成功即视为落盘成功。
 */
export function saveBinding(token: string, deviceName: string): boolean {
  if (cloudStorage) { saveCloudBinding(deviceName); return true; }
  let stored = false;

  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(DEVICE_KEY, deviceName);
    // 回读校验，确认写入成功
    stored = localStorage.getItem(TOKEN_KEY) === token;
  } catch {
    stored = false;
  }

  writeCookie(TOKEN_COOKIE, token);
  writeCookie(DEVICE_COOKIE, deviceName);
  rememberLaunchToken(token);

  if (!stored) stored = readCookie(TOKEN_COOKIE) === token;
  return stored || launchToken() === token;
}

/** 清除绑定凭证（主动解绑或被电脑端撤销）。Cookie 同步失效，避免下次自动恢复。 */
export function clearBinding(): void {
  cloudBinding = null;
  rememberLaunchToken(null);
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(DEVICE_KEY);
  } catch {
    // 忽略
  }
  deleteCookie(TOKEN_COOKIE);
  deleteCookie(DEVICE_COOKIE);
}

/**
 * 请服务端把绑定凭证写成 Cookie 备份。
 *
 * 服务端写的 Cookie 不受 iOS「脚本可写存储 7 天上限」约束，比脚本自己写的更耐久。
 * 失败不阻塞绑定流程：脚本写入的 Cookie 仍然可作为兜底。
 */
export async function persistBindingCookie(serverBase: string, token: string): Promise<boolean> {
  if (cloudStorage) return true;
  try {
    const res = await fetch(`${serverBase}/api/binding/persist`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'same-origin',
      cache: 'no-store',
    });
    if (res.ok && loadBinding()?.token === token && new URL(serverBase).origin === window.location.origin) {
      // 绑定后让浏览器重新读取带个人 start_url 的 manifest。
      // 初次进入页面时 manifest 往往已在授权 Cookie 写入前被读取。
      document.querySelector('link[rel="manifest"]')?.setAttribute(
        'href', `/manifest.webmanifest?v=${Date.now()}`,
      );
    }
    return res.ok;
  } catch {
    return false;
  }
}

// ---------------- 「添加到主屏幕」提示 ----------------

const A2HS_DISMISS_KEY = 'nmrc.a2hsDismissed';

/**
 * 「添加到主屏幕」提示是否已被用户关掉。
 * 只提示一次：反复弹会烦，且这不影响任何核心功能。
 */
export function isA2hsDismissed(): boolean {
  try {
    return localStorage.getItem(A2HS_DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

/** 记住用户已关闭提示。 */
export function dismissA2hs(): void {
  try {
    localStorage.setItem(A2HS_DISMISS_KEY, '1');
  } catch {
    // 忽略
  }
}
