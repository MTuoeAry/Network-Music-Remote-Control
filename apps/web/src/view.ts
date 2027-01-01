/**
 * 移动端界面渲染。
 *
 * 严格遵循 doc/DESIGN.md 与需求验收：
 * - 播放模式按能力展示，进度只显示电脑确认的有效读数。
 * - 缺失字段不留占位符（专辑为空则不显示该行）。
 * - 指令发出后进入等待态，界面数据不变；收到桌面端真实状态后才更新。
 */

import type { PlaybackState, RepeatMode } from '@nmrc/protocol';

import {
  ICON_MUSIC,
  MODE_ICONS,
  ICON_MOON,
  ICON_BACK,
  ICON_MUTED,
  ICON_NEXT,
  ICON_PAUSE,
  ICON_PLAY,
  ICON_PREV,
  ICON_VOLUME,
  ICON_SCAN,
  ICON_CODE,
  ICON_LOCK,
  ICON_MONITOR,
  ICON_CLOSE,
  CONNECTION_VISUAL,
} from './icons';
import { createQueue } from './queue';
import type { RemoteState } from './remote';
import { loadTimerMinutes, validTimerMinutes } from './timer-preferences';
import { h, brand, navigation, iconButton } from './ui';

// 《18 Plus》原图顶部约 14% 是灰色纸套。按图片内容标识匹配，不影响同名歌曲或其他版本。
const sleeveCoverIds = new Set([
  'a6924dcb8f7b0d33b3ae8f724628f46e', // 系统缩略图
  '721497b618d5fefce0854fa8341cabd7', // 网易云高清封面
]);

/** 剩余时间展示：只做格式化，不做本地倒计时（真实值来自桌面端状态）。 */
function formatRemaining(sec: number): string {
  if (sec >= 3600) {
    const hours = Math.floor(sec / 3600);
    const minutes = Math.floor((sec % 3600) / 60);
    return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  }
  if (sec >= 60) return `${Math.ceil(sec / 60)} 分钟`;
  return `${sec} 秒`;
}

function clock(seconds: number): string {
  const pad = (n: number) => String(Math.floor(n)).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  return (hours ? hours + ':' : '') + pad(seconds / 60 % 60) + ':' + pad(seconds % 60);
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
  onQueuePreview: (token: string, index: number | null) => void;
  onGetQueue: (token: string, offset: number) => void;
  onPlayQueueItem: (token: string, id: string) => void;
  onInsertQueueItem: (token: string, id: string) => void;
  onCommand: (
    name: 'play' | 'pause' | 'playPause' | 'next' | 'previous' | 'toggleMute' | 'setSleepTimer' | 'extendSleepTimer' | 'cancelSleepTimer' | 'setRepeatMode' | 'setShuffle' | 'seek',
    params?: { minutes?: number; repeatMode?: RepeatMode; shuffleEnabled?: boolean; position?: number; seekToken?: string },
  ) => void;
  onVolume: (name: 'setVolume' | 'setPlayerVolume', value: number) => void;
  onUnbind: () => void;
  /**
   * 服务端基址（含协议）。封面等静态资源必须跟随它，
   * 否则用 ?server= 跨源调试时封面会请求到当前页面所在源而 404。
   */
  serverBase: string;
  cloud?: boolean;

  onDismissA2hs: () => void;
}

/**
 * 主控制页只创建一次节点，状态更新时就地修改。
 * 拖动音量时保留用户正在编辑的值；播放数据仍只取自桌面端快照。
 */
export interface MainView {
  element: HTMLElement;
  update: (state: RemoteState, showA2hsHint: boolean, updateReady?: boolean) => void;
  dispose: () => void;
}

export function createMainView(handlers: RenderHandlers): MainView {
  const root = h('div', { class: 'screen player-screen' });
  const statusText = h('span', { class: 'connection-state', role: 'status' });
  const deviceText = h('span', { class: 'device' });
  const deviceButton = h('button', { class: 'device-control', type: 'button', 'aria-haspopup': 'dialog',
    'aria-controls': 'connection-panel' }, h('span', { class: 'dot' }), statusText, deviceText,
    h('span', { class: 'ui-icon', html: ICON_BACK }));
  const player = h('span', { class: 'player' });
  const source = h('div', { class: 'player-source' },
    h('span', { class: 'playing-bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')), player);
  const transport = h('span', { class: 'transport-badge' });
  transport.hidden = true;
  const statusLeft = h('div', { class: 'status-left' }, deviceButton, transport);
  const statusbar = h('div', { class: 'statusbar' }, statusLeft, source);
  const refresh = h('button', { type: 'button', class: 'shell-update' }, '刷新使用新版遥控器');
  refresh.addEventListener('click', () => {
    if (!refresh.disabled) window.location.reload();
  });
  const hint = h('div', { class: 'a2hs' }, h('span', { class: 'a2hs-text' },
    '点「分享」→「添加到主屏幕」，保存此手机专用入口，以后点开即用'));
  const dismiss = h('button', { class: 'a2hs-close', type: 'button', 'aria-label': '关闭提示' },
    h('span', { class: 'ui-icon', html: ICON_CLOSE }));
  dismiss.addEventListener('click', handlers.onDismissA2hs);
  hint.append(dismiss);
  const cover = h('div', { class: 'cover-wrap' });
  const title = h('div', { class: 'title' });
  const artist = h('div', { class: 'artist' });
  const album = h('span', { class: 'album' });
  const byline = h('div', { class: 'byline' }, artist);
  const track = h('div', { class: 'track' }, title, byline);
  const queue = createQueue(handlers, clock);
  const elapsed = h('span');
  const length = h('span');
  const fill = h('div', { class: 'progress-fill' });
  const rail = h('div', { class: 'progress-rail', role: 'progressbar', 'aria-label': '播放进度', 'aria-valuemin': '0' }, fill);
  const seekHint = h('span', { class: 'seek-hint', role: 'status' });
  const progress = h('div', { class: 'playback-progress' }, rail, elapsed, seekHint, length);
  const progressLoading = h('div', { class: 'progress-loading', role: 'status' });
  let progressLoadingTimer: number | undefined;
  let progressLoadingKey = '';
  const clearProgressLoading = () => {
    if (progressLoadingTimer !== undefined) {
      window.clearTimeout(progressLoadingTimer);
      progressLoadingTimer = undefined;
    }
    progressLoadingKey = '';
  };
  const showProgressLoading = (key: string) => {
    if (progressLoadingKey !== key) {
      progressLoadingKey = key;
      if (progressLoadingTimer !== undefined) window.clearTimeout(progressLoadingTimer);
      text(progressLoading, '进度加载中…');
      // 电脑停在读不到进度的页面（如歌词页）时不会一直显示“加载中”。
      progressLoadingTimer = window.setTimeout(() => {
        progressLoadingTimer = undefined;
        if (!disposed && progressLoading.parentNode) text(progressLoading, '暂无播放进度');
      }, 4000);
    }
    if (!progressLoading.parentNode) progress.replaceChildren(progressLoading);
    if (!progress.parentNode) panel.insertBefore(progress, controls);
  };
  let seek: HTMLInputElement | null = null;
  let seekKey: string | undefined;
  let seeking = false;
  let seekTimer: number | undefined;
  const controls = h('div', { class: 'controls' });
  const previous = h('button', { class: 'ctrl ctrl-prev', 'aria-label': '上一首', html: ICON_PREV });
  const play = h('button', { class: 'ctrl ctrl-primary', 'aria-label': '播放', html: ICON_PLAY });
  const next = h('button', { class: 'ctrl ctrl-next', 'aria-label': '下一首', html: ICON_NEXT });
  controls.append(play);
  const mode = h('button', { class: 'ctrl mode-icon', type: 'button' });
  const shuffle = h('button', { class: 'ctrl shuffle-icon', type: 'button', 'aria-label': '随机播放', html: MODE_ICONS.shuffle });
  const sleep = h('button', { class: 'ctrl sleep-icon', type: 'button', 'aria-label': '定时暂停',
    'aria-controls': 'sleep-panel', 'aria-expanded': 'false', html: ICON_MOON });
  const modeTip = h('span', { class: 'mode-tip', role: 'status' });
  const modeNames = { off: '顺序播放', one: '单曲循环', all: '列表循环', shuffle: '随机播放' };
  let tipTimer: number | undefined;
  let timerOpen = false;
  mode.addEventListener('click', () => {
    const state = current.playback;
    if (!controllable() || !state?.repeatMode || mode.disabled) return;
    if (state.capabilities.exclusivePlayMode && state.repeatMode === 'one') {
      handlers.onCommand('setShuffle', { shuffleEnabled: true });
    } else {
      const repeatMode = state.capabilities.exclusivePlayMode && state.shuffleEnabled ? 'off'
        : state.repeatMode === 'off' ? 'all' : state.repeatMode === 'all' ? 'one' : 'off';
      handlers.onCommand('setRepeatMode', { repeatMode });
    }
  });
  shuffle.addEventListener('click', () => handlers.onCommand('setShuffle', { shuffleEnabled: !current.playback?.shuffleEnabled }));
  const mute = h('button', { class: 'mute', type: 'button', 'aria-label': '系统静音', html: ICON_VOLUME });
  const slider = h('input', { type: 'range', min: '0', max: '100', step: '1', 'aria-label': 'Windows 系统音量' });
  const value = h('span', { class: 'value' });
  const systemRow = h('div', { class: 'volume-row' }, mute, h('div', { class: 'slider' }, slider), value);
  const playerSlider = h('input', { type: 'range', min: '0', max: '100', step: '1', 'aria-label': '网易云音乐应用音量' });
  const playerValue = h('span', { class: 'value' });
  const playerMark = h('span', { class: 'player-mark', html: ICON_MUSIC });
  const playerRow = h('div', { class: 'volume-row' }, playerMark, h('div', { class: 'slider' }, playerSlider), playerValue);
  const systemTarget = h('button', { type: 'button', 'aria-label': 'Windows 系统音量' },
    h('span', { html: ICON_MONITOR }), '系统');
  const playerTarget = h('button', { type: 'button', 'aria-label': '网易云音乐应用音量' },
    h('span', { html: ICON_MUSIC }), '网易云');
  const targets = h('div', { class: 'volume-targets', role: 'group', 'aria-label': '切换音量控制对象' }, systemTarget, playerTarget);
  const systemNote = h('div', { class: 'volume-note' }, 'Windows 系统音量');
  const muteNote = h('div', { class: 'volume-note', role: 'status' });
  const volume = h('div', { class: 'volume' }, systemRow, systemNote, muteNote);
  let playerSelected = false;
  const timer = h('div', { class: 'timer', id: 'sleep-panel' });
  const updateTimerPanel = () => {
    timer.hidden = !!sleep.parentNode && !timerOpen;
    sleep.setAttribute('aria-expanded', String(!timer.hidden));
  };
  sleep.addEventListener('click', () => {
    timerOpen = !timerOpen;
    updateTimerPanel();
    if (timerOpen) timer.scrollIntoView({ block: 'nearest' });
  });
  const timerLabel = h('span', { class: 'timer-label' }, '定时暂停');
  const timerRemaining = h('span', { class: 'timer-remain' });
  const timerCancel = h('button', { class: 'chip', type: 'button' }, '取消');
  const timerExtend = h('button', { class: 'chip', type: 'button' }, '再加 10 分钟');
  timerExtend.addEventListener('click', () => handlers.onCommand('extendSleepTimer', { minutes: 10 }));
  const timerCustom = h('details', { class: 'timer-custom' });
  const timerInput = h('input', { type: 'number', inputmode: 'numeric', min: '1', max: '180', step: '1',
    value: String(loadTimerMinutes()), 'aria-label': '自定义定时分钟数' });
  const timerApply = h('button', { class: 'chip', type: 'submit' }, '设定');
  const timerError = h('span', { class: 'timer-error', role: 'alert' });
  const timerForm = h('form', { class: 'timer-form', novalidate: '' }, timerInput, h('span', {}, '分钟'), timerApply,
    h('span', { class: 'timer-help' }, '1–180 分钟'), timerError);
  timerCustom.append(h('summary', { class: 'chip' }, '自定义'), timerForm);
  timerForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const minutes = Number(timerInput.value);
    if (!validTimerMinutes(minutes)) { text(timerError, '请输入 1–180 的整数'); return; }
    text(timerError, '');
    if (controllable()) handlers.onCommand('setSleepTimer', { minutes });
  });
  timerInput.addEventListener('input', () => text(timerError, ''));
  const timerChoices = [15, 30, 60].map((minutes) => {
    const button = h('button', { class: 'chip', type: 'button' }, `${minutes} 分`);
    button.addEventListener('click', () => handlers.onCommand('setSleepTimer', { minutes }));
    return button;
  });
  timerCancel.addEventListener('click', () => handlers.onCommand('cancelSleepTimer'));
  const footer = h('div', { class: 'footer' });
  const connectionTitle = h('h2', { id: 'connection-title' });
  const connectionState = h('p');
  const closeConnection = h('button', { type: 'button', class: 'connection-close', 'aria-label': '关闭设备详情' },
    h('span', { class: 'ui-icon', html: ICON_CLOSE }));
  const connection = h('dialog', { id: 'connection-panel', class: 'connection-sheet', 'aria-labelledby': 'connection-title' },
    closeConnection, h('span', { class: 'ui-icon', html: ICON_MONITOR }), connectionTitle, connectionState, footer);
  const toast = h('div', { class: 'toast', role: 'status' });
  const panel = h('div', { class: 'player-panel' }, track, controls, volume, timer, toast);
  const body = h('div', { class: 'now-playing' }, cover, panel);
  root.append(h('div', { class: 'ambient' }), statusbar, body, connection, queue.dialog);

  let current: RemoteState;
  let disposed = false;
  let coverKey: string | null = null;
  let coverRevision = 0;
  let coverLoadingTimer: number | undefined;
  let coverPlaceholderKey = '';
  let coverPendingImage: HTMLImageElement | null = null;
  /** 封面占位：加载中（高清封面尚未就绪）显示轻微动效，否则静态图标；最迟 4 秒停止动效。
   *  复用已有占位节点，避免同一等待过程被重绘导致动效从头闪一下。 */
  const setCoverPlaceholder = (loading: boolean, key: string): void => {
    coverPendingImage?.remove();
    coverPendingImage = null;
    cover.querySelectorAll('img').forEach(node => node.remove());
    cover.setAttribute('data-empty', 'true');
    if (coverLoadingTimer !== undefined) {
      window.clearTimeout(coverLoadingTimer);
      coverLoadingTimer = undefined;
    }
    if (loading) {
      cover.setAttribute('data-loading', 'true');
      coverLoadingTimer = window.setTimeout(() => {
        coverLoadingTimer = undefined;
        cover.removeAttribute('data-loading');
      }, 4000);
    } else cover.removeAttribute('data-loading');
    if (!cover.querySelector('.placeholder')) {
      cover.replaceChildren(h('span', { class: 'placeholder', html: ICON_MUSIC }));
    }
    coverPlaceholderKey = key;
  };
  let playing = false;
  let muted = false;
  let activeTimer: boolean | null = null;
  let rememberedMinutes = loadTimerMinutes();

  const text = (node: HTMLElement, content: string) => {
    if (node.textContent !== content) node.textContent = content;
  };
  const pending = (node: HTMLElement, active: boolean) => {
    if (active) node.setAttribute('data-pending', 'true');
    else node.removeAttribute('data-pending');
  };
  const controllable = () => current.link === 'online' && current.deviceOnline && !current.revoked;
  // 每首歌使用独立滑杆。换歌、失联或能力丢失时，旧手势的 change 无权操作新曲目。
  function clearSeek() {
    window.clearTimeout(seekTimer);
    const old = seek;
    seek = null;
    seeking = false;
    seekKey = undefined;
    old?.remove();
    rail.removeAttribute('aria-hidden');
    text(seekHint, '');
  }
  function displaySeek() {
    const state = current.playback;
    if (!seek || !state || state.position == null || !state.duration) return;
    if (!seeking) seek.value = String(Math.floor(state.position));
    const seconds = seeking ? Number(seek.value) : state.position;
    fill.style.transform = 'scaleX(' + seconds / state.duration + ')';
    text(seekHint, seeking ? '预览 ' + clock(seconds) : current.pending?.name === 'seek' ? '正在跳转…' : '');
    seek.setAttribute('aria-valuetext', clock(seconds) + ' / ' + clock(state.duration));
  }
  function createSeek(token: string, max: number) {
    const input = h('input', { type: 'range', class: 'seek-slider', min: '0', max: String(max),
      step: '1', 'aria-label': '调整播放进度' });
    const active = () => !disposed && seek === input && !input.disabled && !current.pending &&
      controllable() && current.playback?.seekToken === token;
    const cancel = () => {
      if (seek !== input) return;
      seeking = false;
      displaySeek();
    };
    input.addEventListener('pointerdown', () => {
      window.clearTimeout(seekTimer);
      if (active()) seeking = true;
    });
    input.addEventListener('input', () => {
      if (!active()) return;
      seeking = true;
      displaySeek();
    });
    input.addEventListener('change', () => {
      const position = Number(input.value);
      const submit = seeking && active();
      cancel();
      if (submit) handlers.onCommand('seek', { position, seekToken: token });
    });
    input.addEventListener('pointercancel', cancel);
    input.addEventListener('blur', cancel);
    input.addEventListener('pointerup', () => { seekTimer = window.setTimeout(cancel, 0); });
    progress.append(input);
    rail.setAttribute('aria-hidden', 'true');
    return input;
  }
  const playerLevel = () => current.playback?.capabilities.playerVolume &&
    current.playback.player?.id === 'cloudmusic' ? current.playback.playerVolume : null;
  function bindVolume(name: 'setVolume' | 'setPlayerVolume', slider: HTMLInputElement, value: HTMLElement) {
    let editingVolume = false;
    let releaseTimer: number | null = null;
    const updateVolume = () => {
      const level = name === 'setVolume' ? current.playback?.volume : playerLevel();
      slider.disabled = !controllable() || level == null || playerSelected !== (name === 'setPlayerVolume');
      if (slider.disabled) editingVolume = false;
      const pendingVolume = current.pending?.name === name ? current.pending.volume : undefined;
      pending(slider, pendingVolume !== undefined);
      if (!editingVolume) {
        slider.value = String(pendingVolume ?? level ?? 0);
        slider.style.setProperty('--level', slider.value + '%');
        text(value, level == null ? '—' : level + '%');
      }
    };
    const finishEditing = () => {
      editingVolume = false;
      if (!disposed) updateVolume();
    };
    slider.addEventListener('pointerdown', () => {
      if (releaseTimer !== null) window.clearTimeout(releaseTimer);
      if (!slider.disabled) editingVolume = true;
    });
    slider.addEventListener('input', () => {
      if (slider.disabled) return;
      editingVolume = true;
      slider.style.setProperty('--level', slider.value + '%');
      text(value, slider.value + '%');
    });
    slider.addEventListener('change', () => {
      const selected = Number(slider.value);
      const submit = editingVolume && !disposed && !slider.disabled && controllable();
      editingVolume = false;
      if (submit) handlers.onVolume(name, selected);
      else updateVolume();
    });
    // 原生 range 的 change 可能在 pointerup 前后派发；下一轮再同步，避免覆盖即将提交的值。
    slider.addEventListener('pointerup', () => {
      releaseTimer = window.setTimeout(finishEditing, 0);
    });
    slider.addEventListener('pointercancel', finishEditing);
    slider.addEventListener('blur', finishEditing);
    return {
      update: updateVolume,
      dispose() {
        if (releaseTimer !== null) window.clearTimeout(releaseTimer);
      },
    };
  }
  const systemControl = bindVolume('setVolume', slider, value);
  const playerControl = bindVolume('setPlayerVolume', playerSlider, playerValue);
  function updateVolumeTarget() {
    const available = playerLevel() != null;
    if (!available) playerSelected = false;
    // 两个输入各自绑定固定指令。只挂载选中的一条，旧手势不能跨到另一个音量。
    systemControl.update();
    playerControl.update();
    const row = playerSelected ? playerRow : systemRow;
    const selector = available ? targets : systemNote;
    if (!row.parentNode) {
      (playerSelected ? systemRow : playerRow).remove();
      volume.prepend(row);
    }
    if (!selector.parentNode) {
      (available ? systemNote : targets).remove();
      muteNote.before(selector);
    }
    systemTarget.disabled = playerTarget.disabled = !controllable();
    systemTarget.setAttribute('aria-pressed', String(!playerSelected));
    playerTarget.setAttribute('aria-pressed', String(playerSelected));
    targets.classList.toggle('is-player', playerSelected);
    mute.disabled = playerSelected || !controllable() || !current.playback;
    const appMuted = available && current.playback?.playerMuted;
    text(muteNote, appMuted ? (muted ? '系统和网易云均已静音' : '网易云已静音') : muted ? '系统已静音' : '');
  }
  systemTarget.addEventListener('click', () => {
    playerSelected = false;
    updateVolumeTarget();
  });
  playerTarget.addEventListener('click', () => {
    playerSelected = true;
    updateVolumeTarget();
  });
  previous.addEventListener('click', () => handlers.onCommand('previous'));
  next.addEventListener('click', () => handlers.onCommand('next'));
  play.addEventListener('click', () => handlers.onCommand(current.playback?.status === 'playing' ? 'pause' : 'play'));
  mute.addEventListener('click', () => handlers.onCommand('toggleMute'));

  const closeDevice = () => { if (connection.open) connection.close(); };
  const showUnbind = (armed: boolean) => {
    if (!armed) {
      const button = h('button', { class: 'link-btn', type: 'button' }, '解除绑定');
      button.addEventListener('click', () => {
        showUnbind(true);
        footer.querySelector<HTMLButtonElement>('.link-btn:not(.danger)')?.focus();
      });
      footer.replaceChildren(button);
      return;
    }
    const confirm = h('button', { class: 'link-btn danger', type: 'button' }, '确认解绑');
    const cancel = h('button', { class: 'link-btn', type: 'button' }, '取消');
    confirm.addEventListener('click', () => {
      // 让主界面能直接展示解绑失败提示，确认响应前仍保持原连接状态。
      closeDevice();
      handlers.onUnbind();
    });
    cancel.addEventListener('click', () => {
      showUnbind(false);
      footer.querySelector('button')?.focus();
    });
    footer.replaceChildren(h('div', { class: 'unbind-confirm' },
      h('span', { class: 'unbind-text' }, '解绑后需重新扫码绑定'), confirm, cancel));
  };
  deviceButton.addEventListener('click', () => {
    if (connection.open) return;
    showUnbind(false);
    connection.showModal();
  });
  closeConnection.addEventListener('click', closeDevice);
  const hideDevice = () => { if (document.hidden) closeDevice(); };
  connection.addEventListener('click', event => {
    if (event.target !== connection) return;
    const bounds = connection.getBoundingClientRect();
    if (event.clientY < bounds.top || event.clientX < bounds.left || event.clientX > bounds.right) closeDevice();
  });
  window.addEventListener('pagehide', closeDevice);
  document.addEventListener('visibilitychange', hideDevice);

  return {
    element: root,
    update(state, showA2hsHint, updateReady = false) {
      if (disposed) return;
      if (updateReady) {
        refresh.disabled = Boolean(state.pending || state.queueLoading);
        if (!refresh.parentNode) statusbar.after(refresh);
      } else refresh.remove();
      current = state;
      const playback = state.playback;
      const caps = playback?.capabilities;
      const info = statusInfo(state);
      statusbar.setAttribute('data-state', info.key);
      text(statusText, info.text);
      // 只显示当前真实通道：直连需要通道已打开且近期有 pong（由客户端按同一口径计算）。
      const transportText = state.transport === 'lan' ? '直连' : state.transport === 'cloud' ? '云端' : '';
      text(transport, transportText);
      transport.hidden = !transportText;
      if (state.transport === 'lan' || state.transport === 'cloud') {
        transport.dataset.kind = state.transport;
        transport.setAttribute('aria-label', state.transport === 'lan' ? '当前连接方式：局域网直连' : '当前连接方式：云端中转');
        transport.title = state.transport === 'lan' ? '局域网直连' : '云端中转';
      } else {
        delete transport.dataset.kind;
        transport.removeAttribute('aria-label');
        transport.removeAttribute('title');
      }
      const name = state.deviceName || '我的电脑';
      text(deviceText, name);
      text(connectionTitle, name);
      text(connectionState, info.text);
      deviceButton.setAttribute('aria-label', name + '，' + info.text + '，查看设备详情');
      if (showA2hsHint) {
        if (!hint.parentNode) root.insertBefore(hint, body);
      } else hint.remove();

      const coverId = caps?.cover ? playback?.track?.coverId : null;
      const nextCover = coverId
        ? `${handlers.serverBase}/api/cover/${encodeURIComponent(coverId)}` : '';
      const coverTrackKey = [playback?.player?.id ?? '', playback?.track?.title ?? '',
        playback?.track?.artist ?? '', playback?.track?.album ?? '', coverId ?? ''].join('\n');
      // 有曲目且播放器支持封面时，空封面代表高清封面仍在准备：显示加载动效。
      const coverLoading = Boolean(playback?.track?.title) && caps?.cover === true &&
        (playback?.status === 'playing' || playback?.status === 'paused');
      const loadCover = (source: string, attempt: number): void => {
        const targetKey = nextCover;
        const revision = coverRevision;
        const image = h('img', { alt: '歌曲封面', loading: 'eager' }) as HTMLImageElement;
        if (coverId && sleeveCoverIds.has(coverId)) image.classList.add('cover-with-sleeve');
        image.classList.add('cover-pending');
        let settled = false;
        const current = () => !disposed && coverRevision === revision && coverKey === targetKey;
        image.addEventListener('load', async () => {
          if (settled || !current()) return;
          // 部分浏览器 load 早于解码完成。旧请求即使回到同一首也不能接管当前封面。
          if (image.decode) await image.decode().catch(() => {});
          if (settled || !current()) return;
          settled = true;
          if (coverPendingImage === image) coverPendingImage = null;
          if (coverLoadingTimer !== undefined) {
            window.clearTimeout(coverLoadingTimer);
            coverLoadingTimer = undefined;
          }
          cover.removeAttribute('data-loading');
          // 淡入期间保留底图，避免新图仍为透明时露出空白帧。
          window.requestAnimationFrame(() => {
            if (!current() || image.parentNode !== cover) return;
            image.classList.remove('cover-pending');
            image.classList.add('is-ready');
            window.setTimeout(() => {
              if (!current()) return;
              for (const node of Array.from(cover.children)) if (node !== image) node.remove();
              cover.removeAttribute('data-empty');
              coverPlaceholderKey = '';
            }, 220);
          });
        });
        image.addEventListener('error', () => {
          if (settled || !current()) return;
          settled = true;
          if (coverPendingImage === image) coverPendingImage = null;
          image.remove();
          if (disposed) return;
          // 加载失败：保留/恢复占位并继续显示动效；重试耗尽后停止动效。
          const retry = handlers.cloud === true && attempt < 3;
          setCoverPlaceholder(retry, coverTrackKey);
          if (retry) {
            window.setTimeout(() => {
              if (current()) loadCover(targetKey + '?retry=' + (attempt + 1), attempt + 1);
            }, (attempt + 1) * 1000);
          }
        });
        coverPendingImage = image;
        if (!cover.querySelector('.placeholder') && !cover.querySelector('img')) {
          setCoverPlaceholder(coverLoading, coverTrackKey);
          coverPendingImage = image;
        }
        cover.prepend(image);
        image.src = source;
      };
      if (coverKey !== nextCover) {
        coverRevision++;
        coverKey = nextCover;
        coverPendingImage?.remove();
        coverPendingImage = null;
        // 快速切歌时仅保留上一张可见底图。
        const previous = cover.querySelector('img.is-ready');
        cover.querySelectorAll('img').forEach(node => { if (node !== previous) node.remove(); });
        if (nextCover) {
          coverPlaceholderKey = '';
          loadCover(nextCover, 0);
        } else setCoverPlaceholder(coverLoading, coverTrackKey);
      } else if (!nextCover && coverPlaceholderKey !== coverTrackKey) {
        setCoverPlaceholder(coverLoading, coverTrackKey);
      }
      const hasTrack = Boolean(playback?.track?.title);
      text(title, hasTrack ? playback!.track!.title : !playback
        ? controllable() ? '正在读取播放状态…' : '等待电脑连接'
        : playback.status === 'playing' || playback.status === 'paused' ? '歌曲信息暂不可用' : '还没有播放音乐');
      text(artist, hasTrack ? playback!.track!.artist || '未知歌手' : !playback && !controllable()
        ? '连接恢复后自动同步' : '在电脑上打开播放器');
      if (hasTrack && caps?.album && playback?.track?.album) {
        text(album, playback.track.album);
        if (!album.parentNode) byline.append(album);
      } else album.remove();
      source.hidden = !controllable() || !playback?.player?.name;
      text(player, playback?.player?.name ?? '');
      source.classList.toggle('is-playing', controllable() && playback?.status === 'playing');
      if (queue.update(state)) {
        if (!queue.opener.parentNode) track.append(queue.opener);
      } else queue.opener.remove();

      const position = playback?.position;
      const duration = playback?.duration;
      if (controllable() && hasTrack && (playback?.status === 'playing' || playback?.status === 'paused') &&
          position != null && duration != null && Number.isFinite(position) && Number.isFinite(duration) &&
          duration > 0 && position >= 0 && position <= duration) {
        clearProgressLoading();
        if (progressLoading.parentNode) progressLoading.remove();
        text(elapsed, clock(position));
        text(length, clock(duration));
        rail.setAttribute('aria-valuemax', String(duration));
        rail.setAttribute('aria-valuenow', String(position));
        rail.setAttribute('aria-valuetext', clock(position) + ' / ' + clock(duration));
        if (!rail.parentNode) progress.append(rail, elapsed, seekHint, length);
        if (!progress.parentNode) panel.insertBefore(progress, controls);
        const token = playback.seekToken;
        const key = JSON.stringify([token, playback.player?.id, playback.track?.title, playback.track?.artist, duration]);
        if (seekKey !== key) clearSeek();
        if (caps?.seek && token && /^[0-9a-f]{32}$/.test(token) && duration > 1) {
          seekKey = key;
          seek ??= createSeek(token, Math.min(86400, Math.ceil(duration) - 1));
          if (state.pending) seeking = false;
          seek.disabled = !!state.pending;
          pending(seek, state.pending?.name === 'seek');
          displaySeek();
        } else {
          clearSeek();
          fill.style.transform = 'scaleX(' + position / duration + ')';
        }
      } else if (controllable() && hasTrack && (playback?.status === 'playing' || playback?.status === 'paused')) {
        // 换曲和循环回到开头时可能短暂没有读数：保留进度区并如实提示正在读取。
        clearSeek();
        showProgressLoading(JSON.stringify([playback?.player?.id,
          playback?.track?.title, playback?.track?.artist, playback?.track?.album]));
      } else {
        clearSeek();
        clearProgressLoading();
        if (progressLoading.parentNode) progressLoading.remove();
        progress.remove();
      }

      if (caps?.previous !== false) {
        if (!previous.parentNode) controls.insertBefore(previous, play);
      } else previous.remove();
      if (caps?.next !== false) {
        if (!next.parentNode) controls.insertBefore(next, play.nextSibling);
      } else next.remove();
      previous.disabled = !controllable() || !caps?.previous;
      next.disabled = !controllable() || !caps?.next;
      play.disabled = !controllable() || caps?.playPause !== true;
      const nextPlaying = playback?.status === 'playing';
      if (playing !== nextPlaying) {
        playing = nextPlaying;
        play.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
        play.setAttribute('aria-label', playing ? '暂停' : '播放');
      }
      const pendingName = state.pending?.name;
      pending(previous, pendingName === 'previous');
      pending(next, pendingName === 'next');
      pending(play, pendingName === 'playPause' || pendingName === 'play' || pendingName === 'pause');
      const exclusive = caps?.exclusivePlayMode === true;
      const changingMode = pendingName === 'setRepeatMode' || pendingName === 'setShuffle';
      const repeatMode = caps?.repeatMode ? playback?.repeatMode : null;
      const shuffleAvailable = caps?.shuffle === true && playback?.shuffleEnabled != null;
      if (repeatMode != null && playback && (!exclusive || shuffleAvailable)) {
        const key = exclusive && playback.shuffleEnabled ? 'shuffle' : repeatMode;
        const label = !exclusive && key === 'off' ? '不循环' : modeNames[key];
        if (mode.dataset.mode !== key) {
          if (mode.parentNode && mode.hasAttribute('data-pending')) {
            text(modeTip, label);
            window.clearTimeout(tipTimer);
            tipTimer = window.setTimeout(() => text(modeTip, ''), 1400);
          }
          mode.dataset.mode = key;
          mode.innerHTML = MODE_ICONS[key];
        }
        const hint = '当前' + label + '，轻点切换播放模式';
        mode.setAttribute('aria-label', hint);
        mode.title = hint;
        mode.disabled = !controllable() || changingMode;
        pending(mode, changingMode);
        if (!mode.parentNode) controls.prepend(mode);
      } else {
        mode.remove();
        pending(mode, false);
        text(modeTip, '');
      }
      if (shuffleAvailable && !exclusive) {
        shuffle.setAttribute('aria-pressed', String(playback.shuffleEnabled));
        shuffle.disabled = !controllable() || changingMode;
        pending(shuffle, pendingName === 'setShuffle');
        if (!shuffle.parentNode) controls.append(shuffle);
      } else shuffle.remove();
      if (exclusive && mode.parentNode) {
        sleep.disabled = !controllable();
        if (!sleep.parentNode) controls.append(sleep, modeTip);
      } else {
        sleep.remove();
        modeTip.remove();
      }
      controls.classList.toggle('with-side-controls', !!(mode.parentNode || shuffle.parentNode));
      const nextMuted = playback?.muted ?? false;
      if (muted !== nextMuted) {
        muted = nextMuted;
        mute.innerHTML = muted ? ICON_MUTED : ICON_VOLUME;
        mute.setAttribute('aria-label', muted ? '取消系统静音' : '系统静音');
      }
      pending(mute, pendingName === 'toggleMute');
      updateVolumeTarget();

      const remaining = playback?.sleepTimerRemainingSec ?? null;
      if (activeTimer !== (remaining !== null)) {
        activeTimer = remaining !== null;
        timerOpen = activeTimer;
        timer.replaceChildren(timerLabel, ...(activeTimer ? [timerRemaining, timerCancel] : timerChoices), timerCustom);
      }
      sleep.classList.toggle('is-active', activeTimer === true);
      updateTimerPanel();
      if (activeTimer && playback?.sleepTimerCanExtend === true) {
        if (!timerExtend.parentNode) timer.insertBefore(timerExtend, timerCancel);
      } else timerExtend.remove();
      if (remaining !== null) text(timerRemaining, `${formatRemaining(remaining)} 后暂停`);
      const timerBusy = pendingName !== undefined && ['setSleepTimer', 'extendSleepTimer', 'cancelSleepTimer'].includes(pendingName);
      for (const button of [...timerChoices, timerCancel, timerApply]) {
        button.disabled = !controllable() || timerBusy;
        pending(button, timerBusy);
      }
      timerInput.disabled = !controllable() || timerBusy;
      timerExtend.disabled = !controllable() || timerBusy || remaining === null || remaining <= 0 || remaining + 600 > 180 * 60;
      pending(timerExtend, pendingName === 'extendSleepTimer');
      const savedMinutes = loadTimerMinutes();
      if (rememberedMinutes !== savedMinutes) {
        rememberedMinutes = savedMinutes;
        if (document.activeElement !== timerInput) timerInput.value = String(savedMinutes);
      }
      text(toast, state.error ?? (state.pending ? '等待电脑确认…' : ''));
      if (state.error) toast.setAttribute('data-kind', 'error');
      else toast.removeAttribute('data-kind');
    },
    dispose() {
      disposed = true;
      window.clearTimeout(coverLoadingTimer);
      window.removeEventListener('pagehide', closeDevice);
      document.removeEventListener('visibilitychange', hideDevice);
      closeDevice();
      queue.dispose();
      clearSeek();
      window.clearTimeout(tipTimer);
      systemControl.dispose();
      playerControl.dispose();
    },
  };
}

/** 渲染首次使用引导。 */
export function renderOnboarding(handlers: {
  onStart: () => void;
  onManual: () => void;
}): HTMLElement {
  const root = h('div', { class: 'screen flow-screen onboarding-screen' });
  const hero = h('div', { class: 'onboarding-hero' },
    h('div', { class: 'connection-art', html: CONNECTION_VISUAL }),
    h('h1', {}, '电脑上的音乐，', h('br'), '在手边掌控。'),
    h('p', { class: 'flow-description' }, '连接你的电脑，随时切歌、调音量。'));
  const btn = iconButton('扫码绑定', ICON_SCAN);
  btn.addEventListener('click', handlers.onStart);
  const manual = iconButton('输入绑定码', ICON_CODE, true);
  manual.addEventListener('click', handlers.onManual);
  root.append(brand(), hero,
    h('div', { class: 'flow-actions' }, btn, manual),
    h('p', { class: 'flow-footnote' }, '在电脑客户端「设备管理」中生成二维码'));
  return root;
}

/** 渲染输入绑定码界面（扫码不可用时的备用路径）。 */
export function renderBindInput(handlers: {
  notice?: string | null;
  cloud?: boolean;
  onSubmit: (code: string) => void;
  onCancel: () => void;
  error: string | null;
  busy: boolean;
  onScan: () => void;
  /** 是否运行在「添加到主屏幕」的独立窗口里。 */
  standalone?: boolean;
}): HTMLElement {
  const root = h('div', { class: 'screen flow-screen bind-screen' });
  root.append(navigation(handlers.onCancel, '返回', handlers.busy));
  const center = h('div', { class: 'flow-content' });
  const awaitingConfirmation = handlers.busy && handlers.cloud && Boolean(handlers.notice);
  const heading = h('div', { class: 'flow-heading' },
    h('span', { class: 'flow-symbol ui-icon', html: handlers.busy ? ICON_MONITOR : ICON_CODE }),
    h('h1', {}, awaitingConfirmation ? '在电脑上确认' : handlers.busy ? '正在绑定…' : '输入绑定码'),
    h('p', { class: 'flow-description' }, awaitingConfirmation
      ? '请核对两端显示的确认信息，完成此次绑定。'
      : handlers.busy ? '正在连接电脑，请稍候。' : '打开电脑客户端「设备管理」，查看二维码旁的绑定码。'));
  center.append(heading);

  if (handlers.busy) {
    center.append(h('div', { class: 'pair-pending', role: 'status', 'aria-live': 'polite' },
      h('div', { class: 'spinner' }),
      h('p', { class: 'pair-notice' }, handlers.notice || '正在提交绑定请求…')),
    h('p', { class: 'flow-footnote' }, '绑定完成后，会自动进入遥控器。'));
    root.append(center);
    return root;
  }

  if (handlers.standalone) {
    // 自动恢复在入口层先执行；仅未恢复时才展示这里的一次性绑定提示。
    center.append(
      h(
        'p',
        { class: 'flow-tip' },
          handlers.cloud ? '若主屏幕首次打开尚未恢复授权，请在这里完成一次绑定确认。后续打开将自动恢复。' : '旧图标没有保存授权时，先用 Safari 扫码，再从已连接的页面重新添加到主屏幕。',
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

  if (handlers.notice) center.append(h('p', { class: 'notice', role: 'status' }, handlers.notice));
  const submit = h('button', { class: 'btn' }, handlers.busy ? '绑定中…' : '绑定');
  submit.disabled = handlers.busy;

  const doSubmit = () => {
    const code = input.value.trim().toUpperCase().replace(/\s+/g, '');
    if (code.length === 0) return;
    handlers.onSubmit(code);
  };

  // 绑定码有 18 位，手动敲很容易错。iOS 独立窗口同样支持剪贴板读取，
  // 失败时退回「长按输入框粘贴」，不阻塞主流程。
  const paste = h('button', { class: 'link-btn paste-btn', type: 'button' }, '从剪贴板粘贴');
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
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') doSubmit();
  });

  const field = h('div', { class: 'code-field' },
    h('label', { for: 'pairing-code', class: 'field-label' }, '绑定码'), input, paste);
  input.id = 'pairing-code';
  input.setAttribute('enterkeyhint', 'go');
  if (handlers.error) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', 'bind-error'); }
  center.append(field);
  if (handlers.error) {
    center.append(h('div', { class: 'notice', id: 'bind-error', role: 'alert' }, handlers.error));
  }
  const scan = iconButton('扫描电脑二维码', ICON_SCAN, true);
  scan.disabled = handlers.busy;
  scan.addEventListener('click', handlers.onScan);
  center.append(h('div', { class: 'flow-actions' }, submit, scan));

  root.append(center);
  return root;
}

/** 渲染授权失效提示。 */
export function renderRevoked(handlers: { onRebind: () => void }): HTMLElement {
  const root = h('div', { class: 'screen flow-screen' });
  const center = h('div', { class: 'flow-content state-content' });

  center.append(
    h('span', { class: 'flow-symbol ui-icon', html: ICON_LOCK }),
    h('h1', {}, '授权已失效'),
    h('p', { class: 'flow-description' }, '此入口已无法控制电脑，请重新扫码绑定。'),
  );

  const btn = iconButton('重新绑定', ICON_SCAN);
  btn.addEventListener('click', handlers.onRebind);
  center.append(btn);

  root.append(brand(), center);
  return root;
}

/** 渲染加载状态。 */
export function renderLoading(text = '正在连接…', detail?: string): HTMLElement {
  const root = h('div', { class: 'screen flow-screen' });
  const center = h('div', { class: 'flow-content state-content', role: 'status' });
  center.append(h('div', { class: 'spinner' }), h('h1', {}, text));
  if (detail) center.append(h('p', { class: 'flow-description' }, detail));
  root.append(brand(), center);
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
