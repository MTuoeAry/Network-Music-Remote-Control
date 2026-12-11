/**
 * 滚动进场：只为节奏服务，开启「减少动态效果」时完全不生效（见 base.css）。
 */

const items = document.querySelectorAll<HTMLElement>('.reveal');

if (items.length > 0) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const showAll = () => items.forEach((el) => el.classList.add('is-visible'));

  if (reduced || !('IntersectionObserver' in window)) {
    showAll();
  } else {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -12% 0px', threshold: 0.08 },
    );

    items.forEach((el) => observer.observe(el));

    // 兜底：无论如何都不让内容因为脚本或滚动异常而长期不可见
    window.setTimeout(() => {
      showAll();
      observer.disconnect();
    }, 2500);
  }
}
