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

// 让滚动时间线抵消原生滚动位移，唱片和表盘在同一个视口坐标系内交接。
// 只对演示动画做时间平滑，不拦截滚轮、触控板、锚点或键盘滚动。
const caption = stage.querySelector('figcaption')!;
const devices = stage.querySelector<HTMLElement>('.showcase-devices')!;
const nativeTravel = CSS.supports('animation-timeline: scroll(root block)') &&
  CSS.supports('animation-range: 0px 100px');
type Scene = { travel: number; dx: number; dy: number; ratio: number };
let scene: Scene | undefined;
let progress = 0, goal = 0, frame = 0, previous = 0;

function render({ dx, dy, ratio }: Scene, t: number) {
  const size = 1 + (ratio - 1) * t;
  const fade = clamp((t - .52) / .42);
  const merge = fade * fade * (3 - 2 * fade);
  caption.style.opacity = String(clamp(1 - t * 5));
  platter.style.transform = `translate3d(${dx*t}px,${dy*t}px,0) scale(${size}) rotate(${t*92}deg)`;
  platter.style.opacity = String(1 - merge);
  dial.classList.toggle('in-transit', merge < .5);
  dial.style.transform = !merge || t === 1 ? 'none' :
    `translate3d(${dx*(t-1)}px,${dy*(t-1)}px,0) scale(${size/ratio})`;
  dial.style.opacity = String(merge);
}

function advance(now: number) {
  if (!scene) return;
  const dt = previous ? Math.min(40, now - previous) : 16;
  previous = now;
  progress += (goal - progress) * (1 - Math.exp(-dt / 72));
  if (Math.abs(goal - progress) < .0008) progress = goal;
  render(scene, progress);
  frame = progress === goal ? 0 : requestAnimationFrame(advance);
  if (!frame) syncMotion();
}

function onScroll() {
  if (!scene) return;
  const next = clamp(window.scrollY / scene.travel);
  if (next === goal) return;
  goal = next;
  if (!nativeTravel) compensate(scene.travel, goal);
  if (frame) return;
  previous = 0;
  frame = requestAnimationFrame(advance);
}

function compensate(travel: number, t: number) {
  platter.style.translate = `0 ${travel*t}px`;
  dial.style.translate = `0 ${travel*(t-1)}px`;
}

function measureScene() {
  if (frame) {
    cancelAnimationFrame(frame);
    frame = 0;
    syncMotion();
  }
  const width = dial.offsetWidth;
  const diameter = slot.offsetWidth;
  if (reduce.matches || !wide.matches || innerHeight > hero.offsetHeight * 1.6 || !width || !diameter) {
    scene = undefined;
    for (const el of [platter, dial]) {
      el.classList.remove('scroll-linked', 'in-transit');
      for (const prop of ['--travel', 'translate', 'transform', 'opacity']) el.style.removeProperty(prop);
    }
    caption.style.removeProperty('opacity');
    return;
  }
  // 入场时唱片自身还在旋转和缩放，始终从未变换的父容器测量静态布局。
  const from = devices.getBoundingClientRect();
  const bounds = night.getBoundingClientRect();
  const targetY = bounds.top + dial.offsetTop + width / 2;
  const travel = Math.max(1, window.scrollY + targetY - innerHeight * .54);
  const dx = bounds.left + dial.offsetLeft + width / 2 - (from.left + slot.offsetLeft + diameter / 2);
  const dy = targetY - (from.top + slot.offsetTop + diameter / 2) - travel;
  scene = { travel, dx, dy, ratio: width / diameter };
  progress = goal = clamp(window.scrollY / travel);
  if (nativeTravel) {
    for (const el of [platter, dial]) {
      el.style.setProperty('--travel', travel + 'px');
      el.classList.add('scroll-linked');
    }
  } else compensate(travel, goal);
  render(scene, progress);
}
window.addEventListener('scroll', onScroll, { passive: true });
window.addEventListener('resize', measureScene);
const layout = new ResizeObserver(measureScene);
for (const el of [hero, devices, night, dial]) layout.observe(el);
measureScene();

// 示意频谱只使用网页演示状态。一个 SVG 路径绘制全部振幅，静音或离屏时停帧。
const spokes = Array.from({length: 180}, (_, i) => {
  const angle = Math.PI * i / 90;
  const x = Math.cos(angle), y = Math.sin(angle);
  return { angle, x, y, base: `M${(260*x).toFixed(1)} ${(260*y).toFixed(1)}L` };
});
let animation = 0, last = 0, impulse = -1000, energy = 0;
let visible = false;
function draw(now: number) {
  // 转场时保留当前波形，跟随唱片一起移动，避免滚轮每帧重建整圈 SVG。
  if (frame) { animation = 0; return; }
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
    if (!animation && !frame) animation = requestAnimationFrame(draw);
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
reduce.addEventListener('change', () => { measureScene(); syncMotion(); });

hero.addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse' || reduce.matches || frame) return;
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
document.querySelectorAll('.night-copy, .dial, .home-setup-head, .home-step')
  .forEach(element => observer.observe(element));
