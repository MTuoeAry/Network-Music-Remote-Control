/** Shared presentation primitives; no connection or authorization state lives here. */
import { ICON_BACK } from './icons';

export const h = <K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value;
    else if (key === 'html') node.innerHTML = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
};

export function brand(): HTMLElement {
  return h('header', { class: 'brand' },
    h('img', { src: '/brand.svg', alt: '', width: '40', height: '40' }),
    h('div', {}, h('span', { class: 'brand-name' }, 'Orange Remote'),
      h('span', { class: 'brand-caption' }, '音乐遥控')));
}

export function navigation(onBack: () => void, label = '返回', disabled = false): HTMLElement {
  const button = h('button', { class: 'back-btn', type: 'button', 'aria-label': label },
    h('span', { class: 'ui-icon', html: ICON_BACK }), label);
  button.disabled = disabled;
  button.addEventListener('click', onBack);
  return h('nav', { class: 'flow-nav', 'aria-label': '页面导航' }, button);
}

export function iconButton(label: string, icon: string, secondary = false): HTMLButtonElement {
  return h('button', { class: secondary ? 'btn btn-secondary' : 'btn', type: 'button' },
    h('span', { class: 'ui-icon', html: icon }), h('span', {}, label));
}
