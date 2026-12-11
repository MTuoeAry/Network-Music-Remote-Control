/**
 * 导航：滚动后加描边、移动端抽屉开合。
 */

const header = document.getElementById('siteHeader');
const menuBtn = document.getElementById('menuBtn');
const drawer = document.getElementById('mobileDrawer');

if (header) {
  const sync = () => header.classList.toggle('is-scrolled', window.scrollY > 8);
  sync();
  window.addEventListener('scroll', sync, { passive: true });
}

if (menuBtn && drawer) {
  const setOpen = (open: boolean) => {
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? '收起导航菜单' : '展开导航菜单');
    drawer.hidden = !open;
    drawer.classList.toggle('is-open', open);
  };

  menuBtn.addEventListener('click', () => {
    setOpen(menuBtn.getAttribute('aria-expanded') !== 'true');
  });

  drawer.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => setOpen(false));
  });

  document.addEventListener('click', (event) => {
    if (event.target instanceof Node && !header?.contains(event.target)) setOpen(false);
  });
  header?.addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Node && !header.contains(event.relatedTarget)) setOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && menuBtn.getAttribute('aria-expanded') === 'true') {
      setOpen(false);
      menuBtn.focus();
    }
  });

  // 视口变宽后自动收起，避免残留展开状态
  const mq = window.matchMedia('(min-width: 901px)');
  mq.addEventListener('change', (event) => {
    if (event.matches) setOpen(false);
  });
}
