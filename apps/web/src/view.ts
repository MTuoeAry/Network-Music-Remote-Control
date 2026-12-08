/**
 * 移动端界面渲染。
 *
 * 严格遵循 doc/DESIGN.md 与需求验收：
 * - 能力检测为 false 的控件不渲染（无进度条、无播放模式按钮）。
 * - 缺失字段不留占位符（专辑为空则不显示该行）。
 * - 指令发出后进入等待态，界面数据不变；收到桌面端真实状态后才更新。
 */

import type { PlaybackState } from '@nmrc/protocol';

import {
  ICON_MUSIC,
  ICON_MUTED,
  ICON_NEXT,
  ICON_PAUSE,
  ICON_PLAY,
  ICON_PREV,
  ICON_VOLUME,
} from './icons';
import type { RemoteState } from './remote';

const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value;
    else el.setAttribute(key, value);
  }
  for (const child of children) el.append(child);
  return el;
};

/** 剩余时间展示：只做格式化，不做本地倒计时（真实值来自桌面端状态）。 */
function formatRemaining(sec: number): string {
  if (sec >= 3600) {
    const hours = Math.floor(sec / 3600);
    const minutes = Math.round((sec % 3600) / 60);
    return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  }
  if (sec >= 60) return `${Math.ceil(sec / 60)} 分钟`;
  return `${sec} 秒`;
}

/** 状态条文案与状态值。 */
function statusInfo(state: RemoteState): { text: string; key: string } {
  if (state.revoked) return { text: '授权已失效', key: 'offline' };
  switch (state.link) {
    case 'online':
      return state.deviceOnline
        ? { text: '已连接', key: 'online' }
        : { text: '电脑离线，请检查电脑客户端', key: 'offline' };
    case 'connecting':
      return { text: '正在连接…', key: 'connecting' };
    case 'reconnecting':
      return { text: navigator.onLine ? '暂时连不上中转服务，正在重试…' : '手机未联网，联网后自动恢复', key: 'reconnecting' };
    case 'offline':
      return { text: navigator.onLine ? '连接中断，正在尝试恢复' : '手机未联网，联网后自动恢复', key: 'offline' };
    default:
      return { text: '未连接', key: 'offline' };
  }
}

export interface RenderHandlers {
  onCommand: (
    name: 'play' | 'pause' | 'playPause' | 'next' | 'previous' | 'toggleMute' | 'setSleepTimer' | 'cancelSleepTimer',
    params?: { minutes?: number },
  ) => void;
  onVolume: (value: number) => void;
  onUnbind: () => void;
  /**
   * 服务端基址（含协议）。封面等静态资源必须跟随它，
   * 否则用 ?server= 跨源调试时封面会请求到当前页面所在源而 404。
   */
  serverBase: string;

  /** 是否显示「添加到主屏幕」提示（iOS Safari 且非独立窗口，且用户未关闭）。 */
  showA2hsHint: boolean;
  onDismissA2hs: () => void;
}

/** 解绑确认是否已展开。跨重渲染保留，避免状态更新时被意外收起。 */
let unbindArmed = false;

/** 供入口在重渲染前去重判断，避免无变化时重建 DOM（封面会因此闪烁）。 */
export function isUnbindArmed(): boolean {
  return unbindArmed;
}

/**
 * 渲染主控制界面。
 * 控件是否可用、是否显示，全部由 capabilities 与连接状态决定。
 */
export function renderMain(state: RemoteState, handlers: RenderHandlers): HTMLElement {
  const root = h('div', { class: 'screen' });
  root.append(h('div', { class: 'ambient' }));

  // ---------- 状态条 ----------
  const info = statusInfo(state);
  const statusbar = h('div', {
    class: 'statusbar',
    'data-state': info.key,
  });
  statusbar.append(
    h('span', { class: 'dot' }),
    h('span', {}, info.text),
    h('span', { class: 'device' }, state.deviceName ?? ''),
  );
  root.append(statusbar);

  // ---------- 添加到主屏幕提示（仅 iOS Safari，未关闭时显示） ----------
  // 绑定后的安装信息携带可撤销的个人入口，避免依赖 Safari 与主屏幕共享存储。
  if (handlers.showA2hsHint) {
    const hint = h('div', { class: 'a2hs' });
    hint.append(
      h('span', { class: 'a2hs-text' }, '点「分享」→「添加到主屏幕」，保存此手机专用入口，以后点开即用'),
    );
    const dismiss = h('button', { class: 'a2hs-close', type: 'button', 'aria-label': '关闭提示' }, '×');
    dismiss.addEventListener('click', handlers.onDismissA2hs);
    hint.append(dismiss);
    root.append(hint);
  }

  const playback = state.playback;
  const caps = playback?.capabilities;
  const controllable = state.link === 'online' && state.deviceOnline;

  // ---------- 封面 ----------
  const cover = h('div', { class: 'cover-wrap' });
  const hasCover = Boolean(playback?.track?.coverId) && caps?.cover === true;
  if (hasCover && playback?.track?.coverId) {
    const img = h('img', {
      alt: '歌曲封面',
      loading: 'eager',
      src: `${handlers.serverBase}/api/cover/${encodeURIComponent(playback.track.coverId)}`,
    });
    img.addEventListener('error', () => {
      cover.replaceChildren(h('span', { class: 'placeholder', html: ICON_MUSIC }));
    });
    cover.append(img);
  } else {
    cover.setAttribute('data-empty', 'true');
    cover.append(h('span', { class: 'placeholder', html: ICON_MUSIC }));
  }
  root.append(cover);

  // ---------- 曲目信息 ----------
  const track = h('div', { class: 'track' });
  const hasTrack = Boolean(playback?.track?.title);
  if (hasTrack && playback?.track) {
    track.append(h('div', { class: 'title' }, playback.track.title));
    // 歌手缺失时显示提示，不留空
    track.append(
      h('div', { class: 'artist' }, playback.track.artist || '未知歌手'),
    );
    // 专辑仅在有能力且非空时显示，不以假数据占位
    if (caps?.album && playback.track.album) {
      track.append(h('div', { class: 'player' }, playback.track.album));
    }
  } else {
    track.append(h('div', { class: 'title' }, '未在播放'));
    track.append(h('div', { class: 'artist' }, '在电脑上开始播放音乐'));
  }

  // 播放器名
  if (playback?.player?.name) {
    track.append(h('div', { class: 'player' }, playback.player.name));
  }
  root.append(track);

  // ---------- 主控区 ----------
  const controls = h('div', { class: 'controls' });
  const pendingName = state.pending?.name ?? null;

  // 上一首：能力不支持则不渲染
  if (caps?.previous !== false) {
    const prev = h('button', {
      class: 'ctrl',
      'aria-label': '上一首',
      html: ICON_PREV,
    });
    prev.disabled = !controllable || !caps?.previous;
    if (pendingName === 'previous') prev.setAttribute('data-pending', 'true');
    prev.addEventListener('click', () => handlers.onCommand('previous'));
    controls.append(prev);
  }

  // 播放 / 暂停：始终渲染（核心功能）
  const isPlaying = playback?.status === 'playing';
  const playBtn = h('button', {
    class: 'ctrl ctrl-primary',
    'aria-label': isPlaying ? '暂停' : '播放',
    html: isPlaying ? ICON_PAUSE : ICON_PLAY,
  });
  playBtn.disabled = !controllable || caps?.playPause === false;
  if (pendingName === 'playPause' || pendingName === 'play' || pendingName === 'pause') {
    playBtn.setAttribute('data-pending', 'true');
  }
  // 明确下发目标状态，而不是「切换」：
  // 切换键要等播放器内部处理媒体键，实测回写慢（650–1170ms）；
  // 直接 play / pause 走 SMTC 精确接口，本地实测约 35ms。
  playBtn.addEventListener('click', () =>
    handlers.onCommand(playback?.status === 'playing' ? 'pause' : 'play'),
  );
  controls.append(playBtn);

  // 下一首
  if (caps?.next !== false) {
    const next = h('button', {
      class: 'ctrl',
      'aria-label': '下一首',
      html: ICON_NEXT,
    });
    next.disabled = !controllable || !caps?.next;
    if (pendingName === 'next') next.setAttribute('data-pending', 'true');
    next.addEventListener('click', () => handlers.onCommand('next'));
    controls.append(next);
  }

  root.append(controls);

  // 播放进度条：能力检测为 false 时不渲染（网易云实测不支持）
  // 播放模式按钮：同理不渲染
  // 不使用假数据占位。

  // ---------- 音量 ----------
  const volume = h('div', { class: 'volume' });
  const muted = playback?.muted ?? false;

  const muteBtn = h('button', {
    class: 'mute',
    'aria-label': muted ? '取消静音' : '静音',
    html: muted ? ICON_MUTED : ICON_VOLUME,
  });
  muteBtn.disabled = !controllable;
  if (pendingName === 'toggleMute') muteBtn.setAttribute('data-pending', 'true');
  muteBtn.addEventListener('click', () => handlers.onCommand('toggleMute'));

  // 等待确认期间保持用户选择的位置，避免滑块回弹；
  // 这只是控件位置，不代表播放状态，真实音量仍以 state.update 为准。
  const pendingVolume =
    state.pending?.name === 'setVolume' ? state.pending.volume : undefined;
  const shownVolume = pendingVolume ?? playback?.volume ?? 0;

  const slider = h('input', {
    type: 'range',
    min: '0',
    max: '100',
    step: '1',
    'aria-label': '音量',
  }) as HTMLInputElement;
  slider.value = String(shownVolume);
  slider.disabled = !controllable;
  if (pendingVolume !== undefined) slider.setAttribute('data-pending', 'true');

  const valueText = h('span', { class: 'value' }, String(shownVolume));

  // 拖动时只更新显示值；松手后才下发指令，避免高频指令
  slider.addEventListener('input', () => {
    valueText.textContent = slider.value;
  });
  slider.addEventListener('change', () => {
    handlers.onVolume(Number(slider.value));
  });

  volume.append(muteBtn, h('div', { class: 'slider' }, slider), valueText);
  root.append(volume);

  // 明确提示音量作用对象（需求要求），保持单行，避免底部堆两行灰字
  root.append(h('div', { class: 'volume-note' }, 'Windows 系统音量'));

  // ---------- 定时暂停 ----------
  // 计时跑在电脑端：手机锁屏、切网都不影响。界面只显示真实剩余时间（来自状态），
  // 不在前端自行倒计时，避免显示与实机不一致。
  const timerRow = h('div', { class: 'timer' });
  const remaining = playback?.sleepTimerRemainingSec ?? null;

  if (remaining !== null) {
    timerRow.append(h('span', { class: 'timer-label' }, '定时暂停'));
    timerRow.append(h('span', { class: 'timer-remain' }, `${formatRemaining(remaining)} 后暂停`));
    const cancel = h('button', { class: 'chip', type: 'button' }, '取消');
    cancel.addEventListener('click', () => handlers.onCommand('cancelSleepTimer'));
    timerRow.append(cancel);
  } else {
    timerRow.append(h('span', { class: 'timer-label' }, '定时暂停'));
    for (const minutes of [15, 30, 60]) {
      const chip = h('button', { class: 'chip', type: 'button' }, `${minutes} 分`);
      chip.addEventListener('click', () => handlers.onCommand('setSleepTimer', { minutes }));
      timerRow.append(chip);
    }
  }
  root.append(timerRow);

  // ---------- 解除绑定（两步确认，避免误触） ----------
  // 绑定令牌存在手机上，用户必须能自己撤销，否则只能依赖电脑端操作。
  const footer = h('div', { class: 'footer' });

  const showTrigger = (): void => {
    footer.replaceChildren();
    const trigger = h('button', { class: 'link-btn', type: 'button' }, '解除绑定');
    trigger.addEventListener('click', () => {
      unbindArmed = true;
      showConfirm();
    });
    footer.append(trigger);
  };

  const showConfirm = (): void => {
    footer.replaceChildren();
    const row = h('div', { class: 'unbind-confirm' });
    row.append(h('span', { class: 'unbind-text' }, '解绑后需重新扫码绑定'));
    const confirm = h('button', { class: 'link-btn danger', type: 'button' }, '确认解绑');
    confirm.addEventListener('click', () => {
      unbindArmed = false;
      handlers.onUnbind();
    });
    const cancel = h('button', { class: 'link-btn', type: 'button' }, '取消');
    cancel.addEventListener('click', () => {
      unbindArmed = false;
      showTrigger();
    });
    row.append(confirm, cancel);
    footer.append(row);
  };

  if (unbindArmed) showConfirm();
  else showTrigger();
  root.append(footer);

  // ---------- 提示 ----------
  const toast = h('div', { class: 'toast' });
  if (state.error) {
    toast.textContent = state.error;
    toast.setAttribute('data-kind', 'error');
  } else if (state.pending) {
    toast.textContent = '等待电脑确认…';
  }
  root.append(toast);

  return root;
}

/** 渲染首次使用引导。 */
export function renderOnboarding(handlers: {
  onStart: () => void;
  onManual: () => void;
}): HTMLElement {
  const root = h('div', { class: 'screen' });
  const center = h('div', { class: 'center' });

  center.append(
    h('h1', {}, '音乐遥控器'),
    h('p', {}, '用手机控制电脑上的音乐播放，无需安装 App。'),
  );

  const steps = h('ol', { class: 'steps' });
  const items = [
    '在电脑上打开客户端，生成绑定二维码',
    '用手机扫描二维码',
    '绑定完成后即可控制播放',
  ];
  items.forEach((text, index) => {
    steps.append(
      h(
        'li',
        {},
        h('span', { class: 'num' }, `${index + 1}.`),
        h('span', {}, text),
      ),
    );
  });
  center.append(steps);

  const btn = h('button', { class: 'btn' }, '扫码绑定');
  btn.addEventListener('click', handlers.onStart);
  center.append(btn);
  const manual = h('button', { class: 'btn btn-secondary' }, '输入绑定码');
  manual.addEventListener('click', handlers.onManual);
  center.append(manual);

  root.append(center);
  return root;
}

/** 渲染输入绑定码界面（扫码不可用时的备用路径）。 */
export function renderBindInput(handlers: {
  onSubmit: (code: string) => void;
  onCancel: () => void;
  error: string | null;
  busy: boolean;
  onScan: () => void;
  /** 是否运行在「添加到主屏幕」的独立窗口里。 */
  standalone?: boolean;
}): HTMLElement {
  const root = h('div', { class: 'screen' });
  const center = h('div', { class: 'center' });

  center.append(
    h('h1', {}, '输入绑定码'),
    h('p', {}, '在电脑客户端的「设备管理」中可以看到绑定码。'),
  );

  if (handlers.standalone) {
    // iOS 上独立窗口与 Safari 的存储互不相通，必须在这里单独绑定一次，
    // 否则用户会以为「明明在 Safari 绑过了」。
    center.append(
      h(
        'p',
        { class: 'notice' },
        '旧图标没有保存授权时，先用 Safari 扫码，再从已连接的页面重新添加到主屏幕。',
      ),
    );
  }

  const input = h('input', {
    class: 'code-input',
    type: 'text',
    inputmode: 'text',
    autocomplete: 'off',
    autocapitalize: 'characters',
    spellcheck: 'false',
    placeholder: '绑定码',
    'aria-label': '绑定码',
  }) as HTMLInputElement;

  const submit = h('button', { class: 'btn' }, handlers.busy ? '绑定中…' : '绑定');
  submit.disabled = handlers.busy;
  const cancel = h('button', { class: 'btn btn-secondary' }, '返回');
  cancel.disabled = handlers.busy;

  const doSubmit = () => {
    const code = input.value.trim().toUpperCase().replace(/\s+/g, '');
    if (code.length === 0) return;
    handlers.onSubmit(code);
  };

  // 绑定码有 18 位，手动敲很容易错。iOS 独立窗口同样支持剪贴板读取，
  // 失败时退回「长按输入框粘贴」，不阻塞主流程。
  const paste = h('button', { class: 'btn btn-secondary', type: 'button' }, '从剪贴板粘贴');
  paste.addEventListener('click', () => {
    void (async () => {
      try {
        const text = await navigator.clipboard.readText();
        const code = text.trim().toUpperCase().replace(/\s+/g, '');
        if (code.length > 0) {
          input.value = code;
          input.focus();
        }
      } catch {
        input.focus();
      }
    })();
  });

  submit.addEventListener('click', doSubmit);
  cancel.addEventListener('click', handlers.onCancel);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') doSubmit();
  });

  center.append(input, paste);
  if (handlers.error) {
    center.append(h('div', { class: 'notice' }, handlers.error));
  }
  const scan = h('button', { class: 'btn btn-secondary', type: 'button' }, '扫描电脑二维码');
  scan.disabled = handlers.busy;
  scan.addEventListener('click', handlers.onScan);
  center.append(submit, scan, cancel);

  root.append(center);
  return root;
}

/** 渲染授权失效提示。 */
export function renderRevoked(handlers: { onRebind: () => void }): HTMLElement {
  const root = h('div', { class: 'screen' });
  const center = h('div', { class: 'center' });

  center.append(
    h('h1', {}, '授权已失效'),
    h('p', {}, '这台电脑的授权已被撤销，需要重新扫码绑定。'),
  );

  const btn = h('button', { class: 'btn' }, '重新绑定');
  btn.addEventListener('click', handlers.onRebind);
  center.append(btn);

  root.append(center);
  return root;
}

/** 渲染加载状态。 */
export function renderLoading(text = '正在连接…'): HTMLElement {
  const root = h('div', { class: 'screen' });
  const center = h('div', { class: 'center' });
  center.append(h('div', { class: 'spinner' }), h('p', {}, text));
  root.append(center);
  return root;
}

/**
 * 从封面提取主色，用于背景氛围晕染。
 * 失败时返回 null，界面回退到中性背景，不影响可读性。
 */
export async function extractAmbientColor(
  coverId: string,
  serverBase: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const size = 8;
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;

        let r = 0;
        let g = 0;
        let b = 0;
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
          const alpha = data[i + 3] ?? 0;
          if (alpha < 128) continue;
          r += data[i] ?? 0;
          g += data[i + 1] ?? 0;
          b += data[i + 2] ?? 0;
          count++;
        }
        if (count === 0) {
          resolve(null);
          return;
        }
        resolve(`rgb(${Math.round(r / count)}, ${Math.round(g / count)}, ${Math.round(b / count)})`);
      } catch {
        // 跨域或读取失败时回退
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = `${serverBase}/api/cover/${encodeURIComponent(coverId)}`;
  });
}

export type { PlaybackState };
