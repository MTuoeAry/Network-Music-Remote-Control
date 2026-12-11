/**
 * 指南目录高亮：滚动时标出当前章节。
 *
 * 不用 IntersectionObserver 的回调结果做判断（快速滚动时会漏掉已经可见的章节），
 * 而是每次滚动后按位置重新计算，行为更可预期。
 */

const links = document.querySelectorAll<HTMLAnchorElement>('[data-guide-link]');

if (links.length > 0) {
  const targets = [...links]
    .map((link) => {
      const id = link.getAttribute('href')?.slice(1);
      const el = id ? document.getElementById(id) : null;
      return el ? { link, el } : null;
    })
    .filter((item): item is { link: HTMLAnchorElement; el: HTMLElement } => item !== null);

  let ticking = false;

  const update = () => {
    ticking = false;
    const line = 120; // 视口顶部往下这条线以下的第一个章节算「当前」
    let current = targets[0];
    for (const item of targets) {
      if (item.el.getBoundingClientRect().top <= line) current = item;
    }
    for (const item of targets) {
      item.link.classList.toggle('is-active', item === current);
      if (item === current) item.link.setAttribute('aria-current', 'location');
      else item.link.removeAttribute('aria-current');
    }
  };

  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(update);
  };

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  update();
}
