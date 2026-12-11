/**
 * 定时暂停演示控制台：订阅演示状态并渲染倒计时。
 */

import { actions, formatClock, MAX_TIMER_MINUTES, subscribe } from './demo-store';

const CIRCUMFERENCE = 2 * Math.PI * 26;

const root = document.querySelector<HTMLElement>('[data-timer-console]');

if (root) {
  const q = <T extends Element>(selector: string) => root.querySelector<T>(selector);

  const status = q<HTMLElement>('[data-console-status]');
  const digits = q<HTMLElement>('[data-console-digits]');
  const note = q<HTMLElement>('[data-console-note]');
  const arc = q<SVGCircleElement>('[data-console-arc]');
  const presets = root.querySelectorAll<HTMLButtonElement>('[data-console-min]');
  const customButton = q<HTMLButtonElement>('[data-console-custom]');
  const form = q<HTMLFormElement>('[data-console-form]');
  const input = q<HTMLInputElement>('[data-console-input]');
  const error = q<HTMLElement>('[data-console-error]');

  subscribe((state) => {
    const active = state.timerRemaining > 0;
    if (status) {
      status.textContent = active ? '倒计时中' : '未开启';
      status.classList.toggle('is-armed', active);
    }
    if (digits) digits.textContent = active ? formatClock(state.timerRemaining) : '未开启';
    if (note) {
      note.textContent = active
        ? '归零后电脑自动暂停播放，不关机、不影响其他任务'
        : '选一个时长，看倒计时怎么走';
    }
    if (arc) {
      const total = Math.max(1, state.timerMinutes * 60);
      const ratio = active ? state.timerRemaining / total : 0;
      arc.style.strokeDashoffset = (CIRCUMFERENCE * (1 - ratio)).toFixed(2);
    }
    presets.forEach((button) => {
      const minutes = Number(button.dataset.consoleMin);
      button.classList.toggle('is-active', minutes === (active ? state.timerMinutes : 0));
      button.setAttribute('aria-pressed', String(minutes === (active ? state.timerMinutes : 0)));
    });
  });

  presets.forEach((button) => {
    button.addEventListener('click', () => {
      const minutes = Number(button.dataset.consoleMin);
      if (form) form.hidden = true;
      customButton?.setAttribute('aria-expanded', 'false');
      if (minutes === 0) actions.cancelTimer();
      else actions.setTimer(minutes);
    });
  });

  customButton?.addEventListener('click', () => {
    if (!form) return;
    form.hidden = !form.hidden;
    customButton.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) input?.focus();
  });

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const minutes = Number(input?.value);
    if (!actions.setTimer(minutes)) {
      if (error) error.textContent = `请输入 1–${MAX_TIMER_MINUTES} 的整数`;
      return;
    }
    if (error) error.textContent = '';
    form.hidden = true;
    customButton?.setAttribute('aria-expanded', 'false');
    customButton?.focus();
  });
}
