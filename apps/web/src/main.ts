/**
 * 移动端应用入口。
 *
 * 流程：
 * 1. 未绑定 → 引导页（扫码或手动输入绑定码）
 * 2. 已绑定 → 建立会话，展示控制界面
 * 3. 授权失效 → 提示并引导重新绑定
 *
 * 微信内置浏览器处理：微信沙盒与系统浏览器存储隔离，
 * 在微信内完成绑定会导致后续从主屏幕 PWA 打开时凭证丢失，
 * 因此检测到微信时引导用户跳转系统浏览器。
 */

import { DiagRecorder, mountDiagPanel } from './diag';
import { watchShellUpdates } from './shell-update';
import { RemoteClient } from './remote';
import './queue.css';
import { createScanner } from './scanner';
import {
  extractAmbientColor,
  createMainView,
  renderBindInput,
  renderLoading,
  renderOnboarding,
  renderRevoked,
} from './view';
import {
  dismissA2hs,
  isA2hsDismissed,
  isIOS,
  isStandalone,
  isWeChatInApp,
  loadBinding,
  saveBinding,
  enableCloudStorage,
} from './storage';
declare const __CLOUD_RELAY__: boolean;
if (__CLOUD_RELAY__) enableCloudStorage();

type Screen = 'restoring' | 'retrying' | 'onboarding' | 'bind' | 'scan' | 'loading' | 'main' | 'revoked';

const app = document.getElementById('app');
if (!app) throw new Error('缺少 #app 容器');

/** 服务端地址：默认使用当前来源（同源部署），也可用 ?server= 覆盖。 */
function resolveServerBase(): string {
  const params = new URLSearchParams(window.location.search);
  const override = __CLOUD_RELAY__ ? null : params.get('server');
  const base = override ? override : window.location.origin;
  // 允许用 ws:// 形式覆盖；封面等 HTTP 资源需要对应的 http(s) 基址
  return base.replace(/\/+$/, '').replace(/^ws(s?):\/\//i, 'http$1://');
}

/** 读取扫码带来的绑定码。 */
function readPairingCode(): string | null {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('pair');
  return code && code.trim().length > 0 ? code.trim().toUpperCase() : null;
}

const serverBase = resolveServerBase();
const client = new RemoteClient(serverBase, __CLOUD_RELAY__);

const DIAG_KEY = 'nmrc.diag';
/** 排查面板开关：?diag=1 打开并记住（同一浏览器上下文），?diag=0 关闭；默认不挂载任何界面。 */
function diagEnabled(): boolean {
  const flag = new URLSearchParams(window.location.search).get('diag');
  if (flag === '1' || flag === '0') {
    try {
      if (flag === '1') localStorage.setItem(DIAG_KEY, '1');
      else localStorage.removeItem(DIAG_KEY);
    } catch { /* 存储受限时仍按本次参数生效 */ }
    return flag === '1';
  }
  try {
    return localStorage.getItem(DIAG_KEY) === '1';
  } catch {
    return false;
  }
}

if (diagEnabled()) {
  const recorder = new DiagRecorder();
  client.attachDiagnostics(recorder);
  mountDiagPanel({
    recorder,
    status: () => client.diagnosticsStatus(),
    subscribe: listener => client.subscribe(() => listener()),
  });
}

// 订阅时会同步收到 idle。等云端会话核对完再决定是连接还是配对。
let screen: Screen = __CLOUD_RELAY__ ? 'restoring' : 'loading';
let bindError: string | null = null;
let bindBusy = false;
let lastCoverId: string | null = null;
let scanner: ReturnType<typeof createScanner> | null = null;
let mainView: ReturnType<typeof createMainView> | null = null;
let updateReady = false;

/** iOS「添加到主屏幕」提示：只在 iOS Safari 且未安装、未被关闭时出现。 */
let a2hsDismissed = isA2hsDismissed();
function showA2hsHint(): boolean {
  return isIOS() && !isStandalone() && !a2hsDismissed;
}

/** 上次渲染的内容签名。无变化时跳过重建，避免封面图片反复重建导致闪烁。 */
let lastRenderKey = '';

function buildRenderKey(): string {
  const state = client.getState();
  return JSON.stringify({
    screen,
    updateReady,
    bindError,
    bindBusy,
    a2hs: showA2hsHint(),
    link: state.link,
    online: state.deviceOnline,
    name: state.deviceName,
    revoked: state.revoked,
    transport: state.transport,
    pending: state.pending,
    queueLoading: state.queueLoading,
    queueError: state.queueError,
    queuePage: state.queuePage?.offset,
    error: state.error,
    playback: state.playback
      ? {
          status: state.playback.status,
          track: state.playback.track,
          player: state.playback.player,
          volume: state.playback.volume,
          playerVolume: state.playback.playerVolume,
          playerMuted: state.playback.playerMuted,
          muted: state.playback.muted,
          position: state.playback.position,
          duration: state.playback.duration,
          seekToken: state.playback.seekToken,
          queue: state.playback.queue,
          capabilities: state.playback.capabilities,
          repeatMode: state.playback.repeatMode,
          shuffleEnabled: state.playback.shuffleEnabled,
          sleepTimerRemainingSec: state.playback.sleepTimerRemainingSec,
          sleepTimerCanExtend: state.playback.sleepTimerCanExtend,
        }
      : null,
  });
}

function render(): void {
  if (!app) return;

  const key = buildRenderKey();
  if (key === lastRenderKey) return;
  lastRenderKey = key;
  // 连接状态等后台变化不应重建正在使用相机的扫描页。
  if (screen === 'scan' && scanner) return;
  if (screen !== 'scan') { scanner?.dispose(); scanner = null; }

  if (screen === 'main') {
    if (!mainView) {
      mainView = createMainView({
        onCommand: (name, params) => client.sendCommand(name, params),
        onQueuePreview: (token, index) => client.previewQueue(token, index),
        onGetQueue: (token, offset) => client.getQueue(token, offset),
        onPlayQueueItem: (token, id) => client.playQueueItem(token, id),
        onInsertQueueItem: (token, id) => client.insertQueueItem(token, id),
        onVolume: (name, volume) => client.sendCommand(name, { volume }),
        onUnbind: () => client.unbind(),
        serverBase,
        cloud: __CLOUD_RELAY__,
        onDismissA2hs: () => {
          dismissA2hs();
          a2hsDismissed = true;
          render();
        },
      });
      app.replaceChildren(mainView.element);
    }
    mainView.update(client.getState(), showA2hsHint(), updateReady);
    return;
  }
  mainView?.dispose();
  mainView = null;

  app.replaceChildren();

  switch (screen) {
    case 'onboarding':
      app.append(renderOnboarding({ onStart: () => goScan(), onManual: () => goBind() }));
      return;

    case 'scan':
      scanner = createScanner(serverBase, (code) => {
        scanner = null;
        screen = 'bind';
        void submitBind(code);
      }, () => { scanner = null; goBind(); }, () => {
        scanner = null; screen = 'onboarding'; render();
      });
      app.append(scanner.element);
      void scanner.start();
      return;

    case 'bind':
      app.append(
        renderBindInput({
          onSubmit: (code) => void submitBind(code),
          onCancel: () => {
            screen = 'onboarding';
            render();
          },
          error: bindError,
          notice: __CLOUD_RELAY__ && bindBusy && !client.getState().revoked ? client.getState().error : null,
          cloud: __CLOUD_RELAY__,
          busy: bindBusy,
          onScan: () => goScan(),
          standalone: isStandalone(),
        }),
      );
      return;

    case 'retrying':
      app.append(renderLoading('正在恢复连接…', '暂时无法连接云端，正在重试。已有授权会保留。'));
      return;

    case 'restoring':
    case 'loading':
      app.append(renderLoading());
      return;

    case 'revoked':
      app.append(
        renderRevoked({
          onRebind: () => {
            bindError = null;
            screen = 'onboarding';
            render();
          },
        }),
      );
      return;

  }
}

function goBind(): void {
  scanner?.dispose();
  scanner = null;
  bindError = null;
  screen = 'bind';
  render();
}

function goScan(): void {
  scanner?.dispose();
  scanner = null;
  screen = 'scan';
  render();
}

/** 提交绑定码。 */
async function submitBind(code: string): Promise<void> {
  if (__CLOUD_RELAY__) screen = 'bind';
  bindBusy = true;
  bindError = null;
  render();

  const clientName = describeClient();
  const result = await client.bind(code, clientName);

  bindBusy = false;

  if (!result.ok) {
    bindError = result.error ?? '绑定失败';
    screen = 'bind';
    render();
    return;
  }

  // 校验凭证是否真正落盘（隐私模式或存储受限时会失败）
  const stored = loadBinding();
  if (!stored) {
    bindError = '无法保存绑定信息，请检查浏览器存储权限后重试';
    screen = 'bind';
    render();
    return;
  }

  // 清除地址栏中的绑定码，避免泄露
  const url = new URL(window.location.href);
  url.searchParams.delete('pair');
  window.history.replaceState({}, '', url.toString());

  screen = 'main';
  render();
}

/** 生成移动端展示名。 */
function describeClient(): string {
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android 手机';
  return '手机浏览器';
}

// 订阅状态变化
client.subscribe((state) => {
  if (__CLOUD_RELAY__ && bindBusy && state.error) render();
  if (state.revoked) {
    screen = 'revoked';
    render();
    return;
  }

  if (screen === 'main' || screen === 'loading') {
    if (state.link === 'idle' && !client.isBound()) {
      screen = 'onboarding';
      render();
      return;
    }
    screen = 'main';
    render();
  }

  // 封面变化时更新氛围色（仅作背景晕染，不影响文字对比度）
  const coverId = state.playback?.track?.coverId ?? null;
  if (coverId !== lastCoverId) {
    lastCoverId = coverId;
    if (coverId) {
      void extractAmbientColor(coverId, serverBase).then((color) => {
        if (lastCoverId === coverId) {
          document.documentElement.style.setProperty('--ambient', color ?? 'transparent');
        }
      });
    } else {
      document.documentElement.style.setProperty('--ambient', 'transparent');
    }
  }
});

// 启动
async function start(): Promise<void> {
  if (__CLOUD_RELAY__) {
    render();
    try { await client.restoreSession(); }
    catch {
      // A temporary cloud/network failure must not erase a working authorization.
      screen = 'retrying';
      render();
      window.setTimeout(() => void start(), 5000); return;
    }
  }
  // 微信内置浏览器：提示跳转系统浏览器，避免凭证留在微信沙盒
  if (isWeChatInApp() && !client.isBound()) {
    bindError = '检测到微信内置浏览器。请点击右上角选择「在浏览器中打开」后再绑定，避免授权信息丢失。';
  }

  const code = readPairingCode();

  // 已绑定优先。
  // 二维码链接里的一次性绑定码使用后即失效，用户复访旧链接时
  // 若先处理 ?pair=，会被拦在「绑定凭证已过期」页面，而不是进入控制页。
  // 已绑定就忽略并清掉它，让这个地址可以当作固定入口反复打开。
  if (client.isBound()) {
    if (code) {
      const url = new URL(window.location.href);
      url.searchParams.delete('pair');
      window.history.replaceState({}, '', url.toString());
    }
    screen = 'loading';
    render();
    client.connect();
    return;
  }

  if (code) {
    void submitBind(code);
    return;
  }

  screen = 'onboarding';
  render();
}

start();

// 页面隐藏时不主动断开：重连由客户端统一管理
// 仅在卸载时清理定时器
window.addEventListener('pagehide', () => {
  // 保留连接以便快速恢复；destroy 仅用于完全退出
});

// 注册 Service Worker（支持添加到主屏幕后离线打开外壳）
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(registration => {
      if (__CLOUD_RELAY__ && registration) watchShellUpdates(registration, ready => {
        updateReady = ready;
        if (screen === 'main') render();
      });
    }).catch(() => {
      // 注册失败不影响功能
    });
  });
}

export { saveBinding };
