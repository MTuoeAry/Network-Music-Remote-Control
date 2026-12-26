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
let frame = 0;
function scrollScene() {
  frame = 0;
  const progress = Math.min(1, window.scrollY / hero.offsetHeight);
  hero.style.setProperty('--travel', String(progress));
}
window.addEventListener('scroll', () => {
  if (!frame && !reduce.matches) frame = requestAnimationFrame(scrollScene);
}, { passive: true });
scrollScene();

hero.addEventListener('pointermove', event => {
  if (event.pointerType !== 'mouse' || reduce.matches) return;
  const x = event.clientX / innerWidth - .5;
  hero.style.setProperty('--tilt', x * 5 + 'deg');
  hero.style.setProperty('--light', event.clientX + 'px');
});
hero.addEventListener('pointerleave', () => {
  hero.style.removeProperty('--tilt');
  hero.style.removeProperty('--light');
});

const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.target === hero) hero.classList.toggle('offscreen', !entry.isIntersecting);
    else if (entry.isIntersecting) {
      entry.target.classList.add('arrived');
      observer.unobserve(entry.target);
    }
  }
});
observer.observe(hero);
document.querySelectorAll('.night-copy, .sleep-preview, .home-feature-grid article, .home-step')
  .forEach(element => observer.observe(element));
