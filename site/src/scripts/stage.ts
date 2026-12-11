/**
 * 首屏双端舞台的渲染与交互。
 *
 * 只在本页内联动两端示例界面，状态来自 demo-store，不发起任何网络请求。
 * 交互范围与真实产品一致：播放 / 暂停、上一首 / 下一首、系统音量与静音、
 * 定时暂停（预设、自定义、加 10 分钟、取消）。不提供进度与播放模式。
 */

import { demoTracks } from '../data/demo';
import { actions, formatClock, getState, subscribe, type DemoState } from './demo-store';
import { keyboardTabs } from './tabs';

const root = document.querySelector<HTMLElement>('[data-stage]');

if (root) {
  const q = <T extends Element>(selector: string) => root.querySelector<T>(selector);

  const els = {
    winCover: q<HTMLImageElement>('[data-win-cover]'),
    winTitle: q<HTMLElement>('[data-win-title]'),
    winArtist: q<HTMLElement>('[data-win-artist]'),
    winPlayer: q<HTMLElement>('[data-win-player]'),
    winStatus: q<HTMLElement>('[data-win-status]'),
    winVol: q<HTMLElement>('[data-win-vol]'),
    winVolText: q<HTMLElement>('[data-win-vol-text]'),
    winTimer: q<HTMLElement>('[data-win-timer]'),
    winViews: root.querySelectorAll<HTMLElement>('[data-win-view]'),
    winNavs: root.querySelectorAll<HTMLElement>('[data-win-nav]'),
    stageTabs: root.querySelectorAll<HTMLButtonElement>('[data-stage-view]'),

    phoneCover: q<HTMLImageElement>('[data-phone-cover]'),
    phoneTitle: q<HTMLElement>('[data-phone-title]'),
    phoneArtist: q<HTMLElement>('[data-phone-artist]'),
    phonePlayer: q<HTMLElement>('[data-phone-player]'),
    phonePlay: q<HTMLButtonElement>('[data-phone-play]'),
    phonePrev: q<HTMLButtonElement>('[data-phone-prev]'),
    phoneNext: q<HTMLButtonElement>('[data-phone-next]'),
    phoneMute: q<HTMLButtonElement>('[data-phone-mute]'),
    phoneVolume: q<HTMLInputElement>('[data-phone-volume]'),
    phoneVolText: q<HTMLElement>('[data-phone-vol-text]'),
    phoneTimerText: q<HTMLElement>('[data-phone-timer-text]'),
    timerChips: q<HTMLElement>('[data-phone-timer-chips]'),
    timerActive: q<HTMLElement>('[data-phone-timer-active]'),
    timerCustom: q<HTMLButtonElement>('[data-timer-custom]'),
    timerForm: q<HTMLFormElement>('[data-timer-form]'),
    timerInput: q<HTMLInputElement>('[data-timer-input]'),
    timerError: q<HTMLElement>('[data-timer-error]'),
    timerExtend: q<HTMLButtonElement>('[data-timer-extend]'),
    timerCancel: q<HTMLButtonElement>('[data-timer-cancel]'),
    presetButtons: root.querySelectorAll<HTMLButtonElement>('[data-timer-min]'),

    arc: q<SVGPathElement>('[data-sync-arc]'),
    log: q<HTMLElement>('[data-stage-log]'),
  };

  /** 拖动音量期间用户正在编辑的值；不拖动时才跟随状态 */
  let editingVolume = false;
  let lastMessage = '';
  keyboardTabs(els.stageTabs);

  const setText = (el: Element | null, value: string) => {
    if (el && el.textContent !== value) el.textContent = value;
  };

  const pulse = () => {
    if (!els.arc) return;
    els.arc.classList.remove('is-firing');
    void els.arc.getBoundingClientRect();
    els.arc.classList.add('is-firing');
  };

  const renderTrack = (state: DemoState) => {
    const track = demoTracks[state.trackIndex];
    if (els.winCover && els.winCover.getAttribute('src') !== track.cover) {
      els.winCover.setAttribute('src', track.cover);
    }
    if (els.phoneCover && els.phoneCover.getAttribute('src') !== track.cover) {
      els.phoneCover.setAttribute('src', track.cover);
    }
    setText(els.winTitle, track.title);
    setText(els.winArtist, track.artist);
    setText(els.winPlayer, track.player);
    setText(els.phoneTitle, track.title);
    setText(els.phoneArtist, track.artist);
    setText(els.phonePlayer, track.player);

    document.documentElement.style.setProperty('--ambient-primary', track.ambientPrimary);
    document.documentElement.style.setProperty('--ambient-secondary', track.ambientSecondary);
  };

  const renderPlayback = (state: DemoState) => {
    setText(els.winStatus, state.playing ? '正在播放' : '已暂停');
    if (els.phonePlay) {
      els.phonePlay.innerHTML = state.playing
        ? '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>'
        : '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
      els.phonePlay.setAttribute('aria-label', state.playing ? '暂停' : '播放');
    }
  };

  const renderVolume = (state: DemoState) => {
    if (els.winVol) els.winVol.style.width = `${state.volume}%`;
    setText(els.winVolText, state.muted ? '已静音' : `${state.volume}%`);
    if (els.phoneVolume && !editingVolume) {
      els.phoneVolume.value = String(state.volume);
      els.phoneVolume.style.setProperty('--fill', `${state.volume}%`);
      setText(els.phoneVolText, String(state.volume));
    }
    if (els.phoneMute) {
      els.phoneMute.setAttribute('aria-label', state.muted ? '取消静音' : '静音');
      els.phoneMute.innerHTML = state.muted
        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M22 9l-6 6"/><path d="M16 9l6 6"/></svg>'
        : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>';
    }
  };

  const renderTimer = (state: DemoState) => {
    const active = state.timerRemaining > 0;
    if (els.timerChips) els.timerChips.hidden = active;
    if (els.timerActive) els.timerActive.hidden = !active;
    if (els.phoneTimerText) {
      els.phoneTimerText.hidden = !active;
      setText(els.phoneTimerText, active ? `${formatClock(state.timerRemaining)} 后暂停` : '');
    }
    setText(els.winTimer, active ? `${formatClock(state.timerRemaining)} 后暂停` : '未开启');
    els.presetButtons.forEach((button) => {
      button.classList.toggle('is-active', !active && Number(button.dataset.timerMin) === state.timerMinutes);
    });
    if (els.timerExtend) {
      els.timerExtend.disabled = !active || state.timerRemaining + 600 > 180 * 60;
    }
  };

  const renderView = (state: DemoState) => {
    els.winViews.forEach((view) => {
      view.hidden = view.dataset.winView !== state.view;
    });
    els.winNavs.forEach((item) => {
      item.classList.toggle('is-active', item.dataset.winNav === state.view);
      item.setAttribute('aria-pressed', String(item.dataset.winNav === state.view));
    });
    els.stageTabs.forEach((tab) => {
      const selected = tab.dataset.stageView === state.view;
      tab.classList.toggle('is-active', selected);
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    document.getElementById('desktopDemoPanel')?.setAttribute('aria-labelledby', `demo-${state.view}-tab`);
  };

  subscribe((state, event) => {
    renderTrack(state);
    renderPlayback(state);
    renderVolume(state);
    renderTimer(state);
    renderView(state);
    if (event !== 'init' && state.message !== lastMessage) {
      setText(els.log, state.message);
      pulse();
    }
    lastMessage = state.message;
  });

  /** 模拟「等待电脑确认」：按钮先进入等待态，收到状态后才更新界面 */
  const confirm = (button: HTMLElement | null, apply: () => void) => {
    if (button) button.setAttribute('data-pending', 'true');
    window.setTimeout(() => {
      if (button) button.removeAttribute('data-pending');
      apply();
    }, 220);
  };

  els.phonePlay?.addEventListener('click', () => confirm(els.phonePlay, actions.togglePlay));
  els.phonePrev?.addEventListener('click', () => confirm(els.phonePrev, () => actions.step(-1)));
  els.phoneNext?.addEventListener('click', () => confirm(els.phoneNext, () => actions.step(1)));
  els.phoneMute?.addEventListener('click', () => confirm(els.phoneMute, actions.toggleMute));

  els.phoneVolume?.addEventListener('pointerdown', () => {
    editingVolume = true;
  });

  els.phoneVolume?.addEventListener('input', () => {
    editingVolume = true;
    const value = Number(els.phoneVolume?.value ?? 0);
    setText(els.phoneVolText, String(value));
    els.phoneVolume?.style.setProperty('--fill', `${value}%`);
  });

  const finishVolume = () => {
    if (!editingVolume) return;
    editingVolume = false;
    const value = Number(els.phoneVolume?.value ?? getState().volume);
    confirm(null, () => actions.setVolume(value));
  };

  els.phoneVolume?.addEventListener('change', finishVolume);
  els.phoneVolume?.addEventListener('blur', () => {
    editingVolume = false;
  });

  els.presetButtons.forEach((button) => {
    button.addEventListener('click', () =>
      confirm(button, () => actions.setTimer(Number(button.dataset.timerMin))),
    );
  });

  els.timerCustom?.addEventListener('click', () => {
    if (!els.timerForm) return;
    els.timerForm.hidden = !els.timerForm.hidden;
    els.timerCustom?.setAttribute('aria-expanded', String(!els.timerForm.hidden));
    if (!els.timerForm.hidden) els.timerInput?.focus();
  });

  els.timerForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const minutes = Number(els.timerInput?.value);
    if (!actions.setTimer(minutes)) {
      setText(els.timerError, '请输入 1–180 的整数');
      return;
    }
    setText(els.timerError, '');
    if (els.timerForm) els.timerForm.hidden = true;
    els.timerCustom?.setAttribute('aria-expanded', 'false');
    els.timerCancel?.focus();
  });

  els.timerExtend?.addEventListener('click', () => confirm(els.timerExtend, actions.extendTimer));
  els.timerCancel?.addEventListener('click', () => confirm(els.timerCancel, actions.cancelTimer));

  els.stageTabs.forEach((tab) => {
    tab.addEventListener('click', () => actions.setView(tab.dataset.stageView === 'pair' ? 'pair' : 'player'));
  });

  els.winNavs.forEach((item) => {
    item.addEventListener('click', () => {
      const target = item.dataset.winNav;
      if (target === 'player' || target === 'pair') actions.setView(target);
    });
  });
}
