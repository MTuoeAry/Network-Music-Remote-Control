import { tracks } from '../data/tracks';

export const scenes = [...document.querySelectorAll<HTMLImageElement>('.landscape')];
const motion = document.querySelector<HTMLButtonElement>('.motion')!;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const nav = document.querySelector('header')!;

// 只记住当前标签页的外观。浏览器禁用存储时仍可使用所有演示。
function read(key: string) {
  try { return sessionStorage.getItem('orange-preview-' + key); } catch { return null; }
}
function remember(key: string, value: string) {
  try { sessionStorage.setItem('orange-preview-' + key, value); } catch { /* 可选 */ }
}
export function savedScene() {
  const id = read('scene');
  return Math.max(0, tracks.findIndex(track => track.id === id));
}
export function paintScene(index: number) {
  const { id } = tracks[index];
  scenes.forEach((scene, i) => scene.classList.toggle('current', i === index));
  document.body.dataset.theme = id;
  remember('scene', id);
}

let pausedEffects = reduced.matches || read('still') === 'true';
function updateMotion() {
  document.body.classList.toggle('still', pausedEffects);
  motion.title = pausedEffects ? '开启动效' : '暂停动效';
  motion.setAttribute('aria-label', motion.title);
}
motion.addEventListener('click', () => {
  pausedEffects = !pausedEffects;
  remember('still', String(pausedEffects));
  updateMotion();
});
reduced.addEventListener('change', () => {
  pausedEffects = reduced.matches || read('still') === 'true';
  updateMotion();
});

function headerState() {
  nav.classList.toggle('scrolled', scrollY > 16);
}
window.addEventListener('scroll', headerState, { passive: true });
headerState();
document.addEventListener('visibilitychange', () => document.body.classList.toggle('sleeping', document.hidden));
updateMotion();
document.body.classList.add('motion-ready');
motion.hidden = false;
if (document.body.classList.contains('inner-page')) {
  const index = savedScene();
  if (index) scenes[index].decode().then(() => paintScene(index)).catch(() => {});
}
