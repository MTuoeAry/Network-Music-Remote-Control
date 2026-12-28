import { QUEUE_PAGE_SIZE, type QueueItem, type QueueState } from '@nmrc/protocol';
import type { RemoteState } from './remote';
import { ICON_CLOSE } from './icons';
import { h } from './ui';

interface QueueHandlers {
  onGetQueue: (token: string, offset: number) => void;
  onPlayQueueItem: (token: string, id: string) => void;
}

const playlist = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 5h18M3 12h10M3 19h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M16 11.5a.7.7 0 0 1 1.1-.6l5 3.6a.7.7 0 0 1 0 1.1l-5 3.6a.7.7 0 0 1-1.1-.6z" fill="currentColor"/></svg>';
const target = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/></svg>';
const pageOf = (index: number) => index - index % QUEUE_PAGE_SIZE;
const icon = (html: string) => h('span', { class: 'ui-icon', html });

export function createQueue(handlers: QueueHandlers, clock: (seconds: number) => string) {
  const label = h('span');
  const opener = h('button', { type: 'button', class: 'queue-open', 'aria-label': '打开播放队列',
    'aria-haspopup': 'dialog', 'aria-controls': 'queue' }, icon(playlist), label);
  const count = h('span', { class: 'queue-count', role: 'status' });
  const locate = h('button', { type: 'button', 'aria-label': '定位当前歌曲' }, icon(target));
  const close = h('button', { type: 'button', 'aria-label': '关闭播放队列' }, icon(ICON_CLOSE));
  const heading = h('header', { class: 'queue-head' },
    h('h2', { id: 'queue-title' }, '播放队列'), count, locate, close);
  const notice = h('div', { class: 'queue-notice', role: 'status' });
  const before = h('button', { class: 'queue-more', type: 'button' });
  const after = h('button', { class: 'queue-more', type: 'button' });
  const rows = h('ol', { class: 'queue-rows' });
  const scroll = h('div', { class: 'queue-scroll' }, before, rows, after);
  const dialog = h('dialog', { class: 'queue-sheet', id: 'queue', 'aria-labelledby': 'queue-title' },
    heading, notice, scroll);

  let state: RemoteState;
  let queue: QueueState | null = null;
  let start = 0;
  let end = 0;
  let requested = 0;
  let lastKey = '';
  let frame = 0;

  function clear() {
    cancelAnimationFrame(frame);
    rows.replaceChildren();
    start = end = 0;
    lastKey = '';
  }

  function dismiss() {
    window.removeEventListener('resize', center);
    if (dialog.open) dialog.close();
    clear();
  }

  function row(song: QueueItem, index: number, token: string) {
    const number = h('span', { class: 'queue-index', 'aria-hidden': 'true' }, String(index + 1).padStart(2, '0'));
    const bars = h('span', { class: 'queue-bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'));
    const info = h('span', { class: 'queue-info' },
      h('strong', {}, song.title), h('span', {}, song.artist, ' · ', song.album));
    const item = h('button', { type: 'button', class: 'queue-row', 'data-id': song.id },
      number, bars, info, h('span', { class: 'queue-duration' }, clock(song.duration)));
    item.addEventListener('click', () => {
      if (!dialog.open || !item.isConnected || !queue?.canPlay || state.pending ||
          queue.token !== token || song.id === queue.currentId) return;
      handlers.onPlayQueueItem(token, song.id);
    });
    return h('li', {}, item);
  }

  function request(offset: number) {
    if (!queue || !dialog.open || state.queueLoading || offset < 0 || offset >= queue.total) return;
    requested = offset;
    handlers.onGetQueue(queue.token, offset);
  }

  // 只保留相邻三页。往前插入或回收一页时，已在看的那一行保持原位。
  function receive() {
    const page = state.queuePage;
    if (!queue || !page || page.token !== queue.token || page.total !== queue.total ||
        page.offset !== requested || (page.offset >= start && page.offset < end)) return;
    const first = !rows.childElementCount;
    const prepend = !first && page.offset < start;
    const items = page.items.map((song, i) => row(song, page.offset + i, page.token));
    const anchor = prepend ? rows.firstElementChild : rows.lastElementChild;
    const top = anchor?.getBoundingClientRect().top ?? 0;
    if (first || prepend) {
      start = page.offset;
      rows.prepend(...items);
    } else rows.append(...items);
    end = start + rows.childElementCount;
    if (rows.childElementCount > 3 * QUEUE_PAGE_SIZE) {
      const remove = prepend ? end - pageOf(end - 1) : QUEUE_PAGE_SIZE;
      for (let i = 0; i < remove; i++) (prepend ? rows.lastElementChild : rows.firstElementChild)?.remove();
      if (!prepend) start += remove;
      end = start + rows.childElementCount;
    }
    before.hidden = start === 0;
    after.hidden = end === queue.total;
    if (anchor) scroll.scrollTop += anchor.getBoundingClientRect().top - top;
    lastKey = '';
  }

  function center() {
    if (!queue) return;
    const current = rows.children[queue.currentIndex - start];
    if (current) {
      const rect = current.getBoundingClientRect();
      const above = Math.max(0, Math.round((scroll.clientHeight / rect.height - 1) / 2));
      scroll.scrollTop += rect.top - scroll.getBoundingClientRect().top - above * rect.height - 6;
    }
  }

  function showCurrent() {
    if (!queue || !dialog.open) return;
    if (queue.currentIndex >= start && queue.currentIndex < end) { center(); return; }
    clear();
    before.hidden = after.hidden = true;
    requested = pageOf(queue.currentIndex);
    if (state.queuePage?.offset === requested) refresh();
    else handlers.onGetQueue(queue.token, requested);
  }

  function nearEdge() {
    if (!dialog.open || !queue || !rows.childElementCount || state.queueLoading || state.queueError ||
        state.pending?.name === 'playQueueItem') return;
    if (start > 0 && scroll.scrollTop < 120) request(start - QUEUE_PAGE_SIZE);
    else if (end < queue.total && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120) request(end);
  }

  function refresh() {
    if (!queue || !dialog.open) return;
    const firstPage = !rows.childElementCount;
    receive();
    const pendingId = state.pending?.queueItemId;
    const playing = state.playback?.status === 'playing';
    const key = JSON.stringify([queue, playing, state.pending?.name, pendingId, state.error, state.queueError, state.queueLoading]);
    if (lastKey === key) return;
    lastKey = key;
    dialog.classList.toggle('is-playing', playing);
    for (const item of rows.querySelectorAll<HTMLButtonElement>('.queue-row')) {
      const active = item.dataset.id === queue.currentId;
      item.setAttribute('aria-current', String(active));
      item.setAttribute('aria-disabled', String(active || !queue.canPlay || !!state.pending));
      item.classList.toggle('is-waiting', item.dataset.id === pendingId);
    }
    const error = state.queueError || state.error;
    count.textContent = pendingId ? '等待电脑确认…' : label.textContent;
    const hint = error || (!pendingId && !queue.canPlay && queue.total > 1
      ? '点歌需将网易云 3.1.45 最小化或收进托盘' : '');
    notice.textContent = hint;
    notice.hidden = !hint;
    notice.classList.toggle('is-error', !!error);
    if (state.queueError) {
      const retry = h('button', { type: 'button' }, '重试');
      retry.onclick = () => request(requested);
      notice.append(retry);
    }
    const loading = state.queueLoading;
    if (!rows.childElementCount) before.hidden = !loading;
    before.textContent = loading && (!rows.childElementCount || requested < start) ? '正在读取队列…' : '加载前面的歌曲';
    after.textContent = loading && requested === end ? '正在读取队列…' : '加载更多歌曲';
    before.disabled = after.disabled = !!loading;
    if (firstPage && rows.childElementCount) center();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(nearEdge);
  }

  scroll.addEventListener('scroll', nearEdge, { passive: true });
  before.onclick = () => request(start - QUEUE_PAGE_SIZE);
  after.onclick = () => request(end);
  opener.onclick = () => {
    if (!queue || dialog.open) return;
    dialog.showModal();
    window.addEventListener('resize', center);
    showCurrent();
  };
  locate.onclick = showCurrent;
  close.onclick = dismiss;
  dialog.oncancel = dismiss;
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientY < bounds.top || event.clientX < bounds.left || event.clientX > bounds.right) dismiss();
  };
  let drag: number | null = null;
  heading.onpointerdown = event => {
    if ((event.target as HTMLElement).closest('button')) return;
    drag = event.clientY;
    heading.setPointerCapture(event.pointerId);
  };
  heading.onpointermove = event => {
    if (drag !== null) dialog.style.translate = '0 ' + Math.max(0, event.clientY - drag) + 'px';
  };
  heading.onlostpointercapture = () => { drag = null; dialog.style.translate = ''; };
  heading.onpointerup = event => { if (drag !== null && event.clientY - drag > 70) dismiss(); };

  return {
    opener, dialog, dispose: dismiss,
    update(next: RemoteState) {
      state = next;
      const previous = queue;
      queue = state.deviceOnline && !state.revoked && state.link === 'online' ? state.playback?.queue ?? null : null;
      if (!queue) {
        if (previous) dismiss();
        return false;
      }
      if (queue.total !== previous?.total) label.textContent = count.textContent = queue.total + ' 首';
      if (dialog.open && (queue.token !== previous?.token || queue.total !== previous.total)) {
        clear();
        queueMicrotask(showCurrent);
      } else refresh();
      return true;
    },
  };
}
