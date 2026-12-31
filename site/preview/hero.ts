// 只有本页演示，不读取设备状态，不建立配对或播放音频。
const hero = document.querySelector<HTMLElement>('.hero')!;
const covers = [...hero.querySelectorAll<HTMLImageElement>('.art img')];
const scenes = [...hero.querySelectorAll<HTMLImageElement>('.landscape')];
const thumbs = [...hero.querySelectorAll<HTMLButtonElement>('.thumbs button')];
const play = hero.querySelector<HTMLButtonElement>('.play')!;
const mute = hero.querySelector<HTMLButtonElement>('.mute')!;
const volume = hero.querySelector<HTMLInputElement>('.volume input')!;
const output = hero.querySelector<HTMLOutputElement>('output')!;
const motion = document.querySelector<HTMLButtonElement>('.motion')!;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const nav = document.querySelector('header')!;
let current = 0;
let playing = true;
let pausedEffects = reduced.matches;
let saved = Number(volume.value);
let request = 0;
let applied = 0;

function updateMotion() {
  document.body.classList.toggle('still', pausedEffects);
  motion.title = pausedEffects ? '开启动效' : '暂停动效';
  motion.setAttribute('aria-label', motion.title);
}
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
    scenes[i].classList.toggle('current', i === next);
  }
  document.body.dataset.theme = image.dataset.id;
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
motion.addEventListener('click', () => {
  pausedEffects = !pausedEffects;
  updateMotion();
});
reduced.addEventListener('change', () => {
  pausedEffects = reduced.matches;
  updateMotion();
});

function headerState() {
  nav.classList.toggle('scrolled', scrollY > 16);
}
window.addEventListener('scroll', headerState, { passive: true });
headerState();
new IntersectionObserver(([entry]) => {
  hero.classList.toggle('away', !entry.isIntersecting);
}).observe(hero);
document.addEventListener('visibilitychange', () => hero.classList.toggle('sleeping', document.hidden));
updateMotion();
updateVolume();
motion.hidden = false;
hero.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach(node => node.disabled = false);
hero.classList.add('ready');
