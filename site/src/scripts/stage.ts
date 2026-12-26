/** Local simulated state only; no network requests or real device access. */
import { demoTracks } from '../data/demo';
import { actions, subscribe } from './demo-store';
const root = document.querySelector<HTMLElement>('[data-stage]');
if (root) {
  const find = <T extends Element>(selector: string) => root.querySelector<T>(selector);
  const play = find<HTMLButtonElement>('[data-phone-play]');
  const mute = find<HTMLButtonElement>('[data-phone-mute]');
  const volume = find<HTMLInputElement>('[data-phone-volume]');
  const desktop = find<HTMLElement>('.demo-desktop');
  const scenes = root.closest('.home-hero')?.querySelectorAll<HTMLImageElement>('[data-scene]');
  const text = (selector: string, value: string) => {
    const node = find<HTMLElement>(selector);
    if (node && node.textContent !== value) node.textContent = value;
  };
  const hidden = (selector: string, value: boolean) => {
    const node = find<HTMLElement>(selector);
    if (node) node.hidden = value;
  };
  let previous = 0;
  let feedbackTimer: number | undefined;
  subscribe((state, event) => {
    if (event === 'timer') return;
    const track = demoTracks[state.trackIndex];
    for (const side of ['phone', 'win']) {
      text(`[data-${side}-title]`, track.title);
      text(`[data-${side}-artist]`, track.artist);
      const image = find<HTMLImageElement>(`[data-${side}-cover]`);
      if (image && image.getAttribute('src') !== track.cover) image.src = track.cover;
    }
    if (event === 'track') {
      root.classList.toggle('alternate');
      root.dataset.direction = state.trackIndex === (previous + 1) % demoTracks.length ? '1' : '-1';
      previous = state.trackIndex;
      scenes?.forEach(scene => {
        scene.dataset.active = String(scene.dataset.scene === track.scene);
      });
    }
    root.classList.toggle('is-paused', !state.playing);
    root.classList.toggle('is-muted', state.muted);
    text('[data-win-status]', state.playing ? '正在播放' : '已暂停');
    play?.setAttribute('aria-label', state.playing ? '暂停' : '播放');
    hidden('[data-icon-play]', state.playing);
    hidden('[data-icon-pause]', !state.playing);
    hidden('[data-icon-volume]', state.muted);
    hidden('[data-icon-muted]', !state.muted);
    mute?.setAttribute('aria-label', state.muted ? '取消静音' : '静音');
    mute?.setAttribute('aria-pressed', String(state.muted));
    text('[data-win-vol-text]', state.muted ? '已静音' : `${state.volume}%`);
    const fill = find<HTMLElement>('[data-win-vol]');
    if (fill) fill.style.width = `${state.muted ? 0 : state.volume}%`;
    if (volume) {
      volume.value = String(state.muted ? 0 : state.volume);
      volume.style.setProperty('--fill', `${state.muted ? 0 : state.volume}%`);
    }
    if (event !== 'init') {
      text('[data-stage-log]', state.message);
      desktop?.classList.add('is-receiving');
      window.clearTimeout(feedbackTimer);
      feedbackTimer = window.setTimeout(() => desktop?.classList.remove('is-receiving'), 350);
    }
  });
  play?.addEventListener('click', actions.togglePlay);
  find<HTMLButtonElement>('[data-phone-prev]')?.addEventListener('click', () => actions.step(-1));
  find<HTMLButtonElement>('[data-phone-next]')?.addEventListener('click', () => actions.step(1));
  mute?.addEventListener('click', actions.toggleMute);
  volume?.addEventListener('input', () => actions.setVolume(Number(volume.value)));
  root.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach(control => {
    control.disabled = false;
  });
  root.classList.add('is-interactive');
}
