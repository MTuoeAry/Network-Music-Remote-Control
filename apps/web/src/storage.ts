/**
 * 绑定凭证持久化。
 *
 * 需求明确指出：微信内扫码打开网页与系统浏览器「添加到主屏幕 PWA」之间存在
 * 本地存储沙盒隔离（尤其 iOS Safari），可能导致凭证丢失。
 *
 * 处理策略：
 * - 优先使用 localStorage（同一浏览器上下文内持久化）。
 * - 检测到处于微信内置浏览器时，提示用户跳转系统浏览器完成绑定，
 * 避免凭证留在微信沙盒中导致后续打开 PWA 时丢失。
 * - 绑定成功后立即写入并回读校验，确认落盘成功。
 */

const TOKEN_KEY = 'nmrc.bindingToken';
const DEVICE_KEY = 'nmrc.deviceName';

/** 绑定凭证。 */
export interface Binding {
  token: string;
  deviceName: string;
}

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

/** 读取已保存的绑定凭证。 */
export function loadBinding(): Binding | null {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const deviceName = localStorage.getItem(DEVICE_KEY);
    if (!token) return null;
    return { token, deviceName: deviceName ?? '我的电脑' };
  } catch {
    // 隐私模式下 localStorage 可能不可用
    return null;
  }
}

/**
 * 保存绑定凭证。
 * 返回是否成功落盘；失败时调用方应提示用户（可能处于无痕模式或存储受限）。
 */
export function saveBinding(token: string, deviceName: string): boolean {
  try {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(DEVICE_KEY, deviceName);
    // 回读校验，确认写入成功
    return localStorage.getItem(TOKEN_KEY) === token;
  } catch {
    return false;
  }
}

/** 是否 iOS（含 iPadOS）。主屏幕添加到 iOS 才需要手动引导。 */
export function isIOS(): boolean {
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  // iPadOS 13+ 默认使用桌面 UA，用触摸点区分
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}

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

/** 清除绑定凭证。 */
export function clearBinding(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(DEVICE_KEY);
  } catch {
    // 忽略
  }
}
