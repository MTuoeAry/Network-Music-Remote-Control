import { actions, formatClock, getState, subscribe } from './demo-store';

const preview = document.querySelector<HTMLButtonElement>('.sleep-preview');
if (preview) {
  const clock = preview.querySelector<HTMLElement>('.sleep-time')!;
  const label = preview.querySelector<HTMLElement>('.sleep-action')!;
  const arc = preview.querySelector<SVGCircleElement>('.remaining')!;
  preview.hidden = false;
  preview.addEventListener('click', () => {
    if (getState().timerRemaining) return actions.cancelTimer();
    if (!getState().playing) actions.togglePlay();
    actions.setTimer(15, 180);
  });
  subscribe((state, event) => {
    const running = state.timerRemaining > 0;
    const finished = event === 'timer-expired' || (!state.playing && preview.classList.contains('finished'));
    preview.classList.toggle('finished', finished);
    clock.textContent = formatClock(running || finished ? state.timerRemaining : 900);
    arc.style.strokeDashoffset = String(finished ? 100 : running ? 100 - state.timerRemaining / 9 : 0);
    label.textContent = running ? '取消演示' : finished ? '已暂停 · 再演示一次' : '5 秒演示定时暂停';
  });
}

const hero = document.querySelector<HTMLElement>('.home-hero')!;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const slot = hero.querySelector<HTMLElement>('.record-slot')!;
const platter = hero.querySelector<HTMLElement>('.platter')!;
const night = document.querySelector<HTMLElement>('.night')!;
const dial = document.querySelector<HTMLElement>('.dial')!;
const stage = hero.querySelector<HTMLElement>('[data-stage]')!;
const spectrum = hero.querySelector<SVGPathElement>('.spectrum path')!;
const wide = matchMedia('(min-width: 901px)');
const clamp = (n: number) => Math.min(1, Math.max(0, n));

// 在唱片和表盘外层量取静态布局，避免变换后的坐标反过来影响下一帧。
let frame = 0;
function scrollScene() {
  frame = 0;
  if (reduce.matches || !wide.matches || innerHeight > hero.offsetHeight * 1.6) {
    platter.style.removeProperty('transform');
    platter.style.removeProperty('opacity');
    stage.style.removeProperty('--hint');
    dial.classList.remove('in-transit');
    dial.style.removeProperty('--merge');
    dial.style.removeProperty('--approach');
    return;
  }
  const from = slot.getBoundingClientRect();
  const bounds = night.getBoundingClientRect();
  const width = dial.offsetWidth;
  const targetY = bounds.top + dial.offsetTop + width / 2;
  const dx = bounds.left + dial.offsetLeft + width / 2 - (from.left + from.width / 2);
  const dy = targetY - (from.top + from.height / 2);
  const start = Math.max(40, hero.offsetHeight * .12);
  const end = Math.max(start + 1, window.scrollY + targetY - innerHeight * .54);
  const t = clamp((window.scrollY - start) / (end - start));
  const size = 1 + (width / from.width - 1) * t;
  stage.style.setProperty('--hint', String(clamp(1 - t * 6)));
  platter.style.transform = `translate3d(${dx*t}px,${dy*t}px,0) scale(${size}) rotate(${t*155}deg)`;
  const merge = clamp((t - .54) / .35);
  dial.classList.toggle('in-transit', merge < .4);
  // 重叠期间二者使用相同的中心点与直径，移动设备保留原位转场。
  dial.style.setProperty('--approach', t === 1 || !merge ? 'none' :
    `translate3d(${dx*(t-1)}px,${dy*(t-1)}px,0) scale(${size*from.width/width})`);
  platter.style.opacity = String(1 - merge);
  dial.style.setProperty('--merge', String(merge));
}
function queueScroll() {
  if (!frame) frame = requestAnimationFrame(scrollScene);
}
window.addEventListener('scroll', queueScroll, { passive: true });
window.addEventListener('resize', queueScroll);
scrollScene();

// 示意频谱只使用网页演示状态。一个 SVG 路径绘制全部振幅，静音或离屏时停帧。
const spokes = Array.from({length: 180}, (_, i) => {
  const angle = Math.PI * i / 90;
  const x = Math.cos(angle), y = Math.sin(angle);
  return { angle, x, y, base: `M${(260*x).toFixed(1)} ${(260*y).toFixed(1)}L` };
});
let animation = 0, last = 0, impulse = -1000, energy = 0;
let visible = false;
function draw(now: number) {
  animation = requestAnimationFrame(draw);
  if (now - last < 30) return;
  last = now;
  const state = getState();
  const t = now / 1000;
  energy += (state.volume / 100 - energy) * .18;
  const wave = energy * (.6 + .4 * Math.pow(Math.cos(t * 3.6), 6));
  const burst = Math.max(0, 1 - (now - impulse) / 820);
  let path = '';
  for (const {angle, x, y, base} of spokes) {
    const band = Math.sin(angle * 5 + t * 3 + state.trackIndex) + Math.cos(angle * 9 - t * 4.5);
    const peak = (.5 + band * .25) * (.68 + .32 * Math.cos(angle * 39 + t * 12));
    const radius = 264 + Math.min(74, peak * (wave * 106 + burst * 52));
    path += base + (radius*x).toFixed(1) + ' ' + (radius*y).toFixed(1);
  }
  spectrum.setAttribute('d', path);
}
function syncMotion() {
  const state = getState();
  const active = visible && !document.hidden && !reduce.matches;
  hero.classList.toggle('offscreen', !active);
  if (active && state.playing && !state.muted && state.volume > 0) {
    if (!animation) animation = requestAnimationFrame(draw);
  } else {
    cancelAnimationFrame(animation);
    animation = 0;
    spectrum.removeAttribute('d');
  }
}
subscribe((state, event) => {
  if (event === 'timer') return;
  if (event === 'track' || event === 'play') impulse = performance.now();
  stage.style.setProperty('--energy', String(state.muted ? 0 : state.volume / 100));
  syncMotion();
});
document.addEventListener('visibilitychange', syncMotion);
reduce.addEventListener('change', () => { syncMotion(); queueScroll(); });

hero.addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse' || reduce.matches) return;
  const x = event.clientX / innerWidth - .5;
  hero.style.setProperty('--tilt', x * 95 + 'deg');
  hero.style.setProperty('--depth', x * 26 + 'px');
});
hero.addEventListener('pointerleave', () => {
  hero.style.removeProperty('--tilt');
  hero.style.removeProperty('--depth');
});

const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.target === hero) {
      visible = entry.isIntersecting;
      syncMotion();
    } else if (entry.isIntersecting) {
      entry.target.classList.add('arrived');
      observer.unobserve(entry.target);
    }
  }
});
observer.observe(hero);
document.querySelectorAll('.night-copy, .dial, .home-feature-grid article, .home-setup-head, .home-step')
  .forEach(element => observer.observe(element));
