// 只有本页演示，不读取设备状态，不建立配对或播放音频。
import { scenes, savedScene, paintScene } from './scene';

const hero = document.querySelector<HTMLElement>('.hero')!;
const covers = [...hero.querySelectorAll<HTMLImageElement>('.art img')];
const thumbs = [...hero.querySelectorAll<HTMLButtonElement>('.thumbs button')];
const play = hero.querySelector<HTMLButtonElement>('.play')!;
const mute = hero.querySelector<HTMLButtonElement>('.mute')!;
const volume = hero.querySelector<HTMLInputElement>('.volume input')!;
const output = hero.querySelector<HTMLOutputElement>('output')!;
let current = 0;
let playing = true;
let saved = Number(volume.value);
let request = 0;
let applied = 0;

function updatePlay(value: boolean) {
  playing = value;
  hero.classList.toggle('paused', !playing);
  play.setAttribute('aria-label', playing ? '暂停' : '播放');
}
async function select(index: number) {
  current = (index + covers.length) % covers.length;
  const next = current;
  const id = ++request;
  const image = covers[next];
  // 慢网时保留上一个完整场景，连点只展示最后选择的曲目。
  await Promise.all([image, scenes[next]].map(img => img.decode().catch(() => undefined)));
  if (id !== request) return;
  if (!image.naturalWidth || !scenes[next].naturalWidth) {
    current = applied;
    return;
  }
  applied = next;
  for (const [i, thumb] of thumbs.entries()) {
    thumb.setAttribute('aria-pressed', String(i === next));
    covers[i].classList.toggle('current', i === next);
  }
  paintScene(next);
  for (const label of document.querySelectorAll('.lesson-song')) label.textContent = image.dataset.song!;
  for (const cover of document.querySelectorAll<HTMLImageElement>('.lesson-cover')) cover.src = image.src;
  hero.querySelector('.meta h2')!.textContent = image.dataset.song!;
  hero.querySelector('.meta p')!.textContent = image.dataset.artist!;
  hero.querySelector('.counter b')!.textContent = String(next + 1).padStart(2, '0');
  updatePlay(true);
}

function updateVolume() {
  const value = volume.valueAsNumber;
  if (value) saved = value;
  mute.setAttribute('aria-pressed', String(!value));
  mute.setAttribute('aria-label', value ? '静音' : '取消静音');
  output.value = value + '%';
  volume.style.setProperty('--level', output.value);
  volume.setAttribute('aria-valuetext', output.value);
  hero.classList.toggle('silent', value === 0);
  hero.style.setProperty('--level', String(value / 100));
}
hero.querySelector('.prev')!.addEventListener('click', () => select(current - 1));
hero.querySelector('.next')!.addEventListener('click', () => select(current + 1));
thumbs.forEach((button, index) => button.addEventListener('click', () => select(index)));
// 只跟踪在封面开始的横向手势，纵向滑动由浏览器滚动页面。
const art = hero.querySelector<HTMLElement>('.art')!;
let swipe: { x: number; y: number; pointer: number } | undefined;
art.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0) return;
  swipe = { x: event.clientX, y: event.clientY, pointer: event.pointerId };
  art.setPointerCapture(event.pointerId);
});
art.addEventListener('pointerup', event => {
  if (swipe?.pointer !== event.pointerId) return;
  const dx = event.clientX - swipe.x;
  const dy = event.clientY - swipe.y;
  swipe = undefined;
  if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.5) {
    select(current + (dx < 0 ? 1 : -1));
  }
});
art.addEventListener('lostpointercapture', () => { swipe = undefined; });
play.addEventListener('click', () => {
  ++request;
  current = applied;
  updatePlay(!playing);
});
mute.addEventListener('click', () => {
  volume.valueAsNumber = volume.valueAsNumber ? 0 : saved;
  updateVolume();
});
volume.addEventListener('input', updateVolume);

updateVolume();
const initial = savedScene();
if (initial) select(initial);
hero.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach(node => node.disabled = false);
hero.classList.add('ready');

const workflow = document.querySelector<HTMLElement>('#workflow')!;
const steps = [...workflow.querySelectorAll<HTMLButtonElement>('li button')];
const links = workflow.querySelectorAll<HTMLAnchorElement>('.lesson-actions a');
const trySong = workflow.querySelector<HTMLButtonElement>('.try-song')!;
function showStep(index: number) {
  workflow.dataset.step = String(index + 1);
  steps.forEach((step, i) => step.setAttribute('aria-pressed', String(i === index)));
  links.forEach((link, i) => link.hidden = i !== index);
  trySong.hidden = index !== steps.length - 1;
}
steps.forEach((step, i) => {
  step.disabled = false;
  step.addEventListener('click', () => showStep(i));
});
trySong.addEventListener('click', () => select(current + 1));
showStep(0);

// 只保留当前屏的局部动效，风景由两屏共享。
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) entry.target.classList.toggle('away', !entry.isIntersecting);
});
observer.observe(hero);
observer.observe(workflow);
