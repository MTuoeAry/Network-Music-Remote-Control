/**
 * 使用场景标签切换。
 */

const tabs = document.querySelector<HTMLElement>('[data-scenarios]');

if (tabs) {
  const buttons = tabs.querySelectorAll<HTMLButtonElement>('[data-scenario]');
  const title = document.querySelector<HTMLElement>('[data-scenario-title]');
  const body = document.querySelector<HTMLElement>('[data-scenario-body]');
  const actions = document.querySelector<HTMLElement>('[data-scenario-actions]');

  buttons.forEach((button) => {
    button.addEventListener('click', () => {
      buttons.forEach((item) => {
        const active = item === button;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-selected', String(active));
      });
      if (title) title.textContent = button.dataset.title ?? '';
      if (body) body.textContent = button.dataset.body ?? '';
      if (actions) actions.textContent = button.dataset.actions ?? '';
    });
  });
}
