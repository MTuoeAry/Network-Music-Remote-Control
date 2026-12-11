/**
 * 三步上手：点选步骤，切换下方的补充说明。
 */

const rail = document.querySelector<HTMLElement>('[data-workflow]');
const detail = document.querySelector<HTMLElement>('[data-step-detail]');

if (rail && detail) {
  const steps = rail.querySelectorAll<HTMLButtonElement>('[data-step]');
  const title = detail.querySelector<HTMLElement>('[data-step-title]');
  const copy = detail.querySelector<HTMLElement>('[data-step-copy]');

  const select = (button: HTMLButtonElement) => {
    steps.forEach((item) => {
      const active = item === button;
      item.classList.toggle('is-active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    if (title) title.textContent = button.dataset.stepTitle ?? '';
    if (copy) copy.textContent = button.dataset.stepDetail ?? '';
  };

  steps.forEach((button) => {
    button.addEventListener('click', () => select(button));
    button.addEventListener('focus', () => select(button));
  });
}
