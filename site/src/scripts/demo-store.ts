/**
 * 演示状态的唯一来源。
 *
 * 当前首页只呈现播放、切歌、系统音量与静音；计时/视图 API 仅保留旧组件兼容，
 * 不在首页加载相应控件或启动计时。所有状态只存在于页面内存中，
 * 不发起网络请求，不连接真实设备。
 */

import { demoInitialVolume, demoTracks } from '../data/demo';

export const MAX_TIMER_MINUTES = 180;
export const EXTEND_MINUTES = 10;

export interface DemoState {
  trackIndex: number;
  playing: boolean;
  volume: number;
  muted: boolean;
  /** 已设定的总分钟数，0 表示未开启 */
  timerMinutes: number;
  timerRemaining: number;
  view: 'player' | 'pair';
  /** 最近一次操作的中文描述，用于界面反馈 */
  message: string;
}

export type DemoEvent =
  | 'init'
  | 'play'
  | 'track'
  | 'volume'
  | 'mute'
  | 'timer'
  | 'timer-expired'
  | 'view';

type Listener = (state: DemoState, event: DemoEvent) => void;

const state: DemoState = {
  trackIndex: 0,
  playing: true,
  volume: demoInitialVolume,
  muted: false,
  timerMinutes: 0,
  timerRemaining: 0,
  view: 'player',
  message: '点一点切歌、音量或定时，看两端一起变化。',
};

const listeners = new Set<Listener>();
let ticker: number | undefined;

const emit = (event: DemoEvent) => {
  for (const listener of listeners) listener(state, event);
};

const stopTicker = () => {
  if (ticker !== undefined) window.clearInterval(ticker);
  ticker = undefined;
};

const startTicker = () => {
  stopTicker();
  ticker = window.setInterval(() => {
    if (state.timerRemaining <= 0) return;
    state.timerRemaining -= 1;
    if (state.timerRemaining <= 0) {
      state.timerRemaining = 0;
      state.timerMinutes = 0;
      state.playing = false;
      state.message = '演示：倒计时结束，电脑已暂停播放。';
      stopTicker();
      emit('timer-expired');
      return;
    }
    emit('timer');
  }, 1000);
};

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  listener(state, 'init');
  return () => listeners.delete(listener);
}

export function getState(): Readonly<DemoState> {
  return state;
}

export const actions = {
  togglePlay() {
    state.playing = !state.playing;
    state.message = state.playing ? '演示：电脑已开始播放。' : '演示：电脑已暂停播放。';
    emit('play');
  },

  step(delta: number) {
    state.trackIndex = (state.trackIndex + delta + demoTracks.length) % demoTracks.length;
    state.playing = true;
    state.message = `演示：已切到《${demoTracks[state.trackIndex].title}》。`;
    emit('track');
  },

  setVolume(value: number) {
    state.volume = Math.min(100, Math.max(0, Math.round(value)));
    state.muted = false;
    state.message = `演示：Windows 系统音量已调到 ${state.volume}%。`;
    emit('volume');
  },

  toggleMute() {
    state.muted = !state.muted;
    state.message = state.muted ? '演示：电脑已静音。' : '演示：电脑已取消静音。';
    emit('mute');
  },

  setTimer(minutes: number) {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_TIMER_MINUTES) return false;
    state.timerMinutes = minutes;
    state.timerRemaining = minutes * 60;
    state.message = `演示：已设定 ${minutes} 分钟后暂停。`;
    startTicker();
    emit('timer');
    return true;
  },

  extendTimer() {
    if (state.timerRemaining <= 0) return false;
    const next = state.timerRemaining + EXTEND_MINUTES * 60;
    if (next > MAX_TIMER_MINUTES * 60) return false;
    state.timerRemaining = next;
    state.timerMinutes = Math.max(state.timerMinutes, Math.ceil(next / 60));
    state.message = `演示：已再加 ${EXTEND_MINUTES} 分钟。`;
    emit('timer');
    return true;
  },

  cancelTimer() {
    state.timerMinutes = 0;
    state.timerRemaining = 0;
    state.message = '演示：定时暂停已取消。';
    stopTicker();
    emit('timer');
  },

  setView(view: 'player' | 'pair') {
    if (state.view === view) return;
    state.view = view;
    state.message = view === 'pair' ? '演示：电脑端已切到设备管理。' : '演示：电脑端已切到运行概览。';
    emit('view');
  },
};

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
