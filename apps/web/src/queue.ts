import { QUEUE_PAGE_SIZE, type QueueItem, type QueueState } from '@nmrc/protocol';
import type { RemoteState } from './remote';
import { ICON_CLOSE } from './icons';
import { h } from './ui';

interface QueueHandlers {
  onQueuePreview: (token: string, index: number | null) => void;
  onGetQueue: (token: string, offset: number) => void;
  onPlayQueueItem: (token: string, id: string) => void;
  onInsertQueueItem: (token: string, id: string) => void;
}

const playlist = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 5h18M3 12h10M3 19h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M16 11.5a.7.7 0 0 1 1.1-.6l5 3.6a.7.7 0 0 1 0 1.1l-5 3.6a.7.7 0 0 1-1.1-.6z" fill="currentColor"/></svg>';
const insertIcon = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 5h17M3 11h9M3 17h6m8-5v9m-4.5-4.5h9" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const target = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/></svg>';
const pageOf = (index: number) => index - index % QUEUE_PAGE_SIZE;
const icon = (html: string) => h('span', { class: 'ui-icon', html });

export function createQueue(handlers: QueueHandlers, clock: (seconds: number) => string) {
  const label = h('span');
  const opener = h('button', { type: 'button', class: 'queue-open', 'aria-label': '打开播放队列',
    'aria-haspopup': 'dialog', 'aria-controls': 'queue' }, icon(playlist), label);
  const count = h('span', { class: 'queue-count', role: 'status' });
  const insertLabel = h('span', {}, '插播');
  const insert = h('button', { type: 'button', class: 'queue-insert', hidden: '',
    'aria-label': '插播一首（实验功能）', 'aria-expanded': 'false', 'aria-controls': 'queue-insert-help' },
    h('span', {}, icon(insertIcon), insertLabel));
  const insertHelp = h('div', { id: 'queue-insert-help', class: 'queue-insert-help', role: 'status', hidden: '' },
    h('strong', {}, '选一首歌立即插播', h('small', {}, '实验功能')),
    h('span', {}, '会唤起电脑上的网易云，把歌曲移到当前曲后，'),
    h('span', {}, '可能重排随机顺序。'));
  const locate = h('button', { type: 'button', 'aria-label': '定位当前歌曲' }, icon(target));
  const close = h('button', { type: 'button', 'aria-label': '关闭播放队列' }, icon(ICON_CLOSE));
  const heading = h('header', { class: 'queue-head' },
    h('h2', { id: 'queue-title' }, '播放队列'), count, insert, locate, close);
  const notice = h('div', { class: 'queue-notice', role: 'status' });
  const before = h('button', { class: 'queue-more', type: 'button' });
  const after = h('button', { class: 'queue-more', type: 'button' });
  const rows = h('ol', { class: 'queue-rows' });
  const scroll = h('div', { class: 'queue-scroll' }, before, rows, after);
  const dialog = h('dialog', { class: 'queue-sheet', id: 'queue', 'aria-labelledby': 'queue-title' },
    heading, insertHelp, notice, scroll);

  let state: RemoteState;
  let queue: QueueState | null = null;
  let start = 0;
  let end = 0;
  let requested = 0;
  let lastKey = '';
  let frame = 0;
  let centered: { id: string; top: number } | null = null;
  let previewTimer = 0;
  let scrollingSince: number | undefined;
  let preview: { token: string; index: number; at: number } | null = null;

  function stopPreviewTimer() {
    window.clearTimeout(previewTimer);
    scrollingSince = undefined;
  }

  function releasePreview() {
    stopPreviewTimer();
    if (preview) handlers.onQueuePreview(preview.token, null);
    preview = null;
  }

  function canPreview() {
    return dialog.open && !document.hidden && insertHelp.hidden && queue?.canPlay && queue.canPreview &&
      !state.pending && !state.queueError && !state.error && state.playback?.queue?.token === queue.token;
  }

  function prepare(index: number) {
    if (!queue || !canPreview()) return;
    const at = performance.now();
    if (preview && preview.token === queue.token && Math.abs(preview.index - index) < 3 && at - preview.at < 5000) return;
    preview = { token: queue.token, index, at };
    handlers.onQueuePreview(queue.token, index);
  }

  // 短滑停稳后发一次。连续翻页也要定期传递最新位置，否则电脑会一直停在首屏。
  // 中间页按实际可见行取中点，首尾贴边时定位对应的边界行。
  function prepareVisible() {
    window.clearTimeout(previewTimer);
    if (!canPreview()) { scrollingSince = undefined; return; }
    const now = performance.now();
    scrollingSince ??= now;
    const delay = Math.min(160, scrollingSince + 320 - now);
    previewTimer = window.setTimeout(() => {
      scrollingSince = undefined;
      if (!queue || !canPreview() || !rows.childElementCount) return;
      if (start === 0 && scroll.scrollTop <= 1) { prepare(0); return; }
      if (end === queue.total && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight <= 1) {
        prepare(end - 1);
        return;
      }
      const bounds = scroll.getBoundingClientRect();
      const y = (bounds.top + bounds.bottom) / 2;
      for (let i = 0; i < rows.childElementCount; i++) {
        const rect = rows.children[i]?.getBoundingClientRect();
        if (rect && rect.top <= y && rect.bottom > y) { prepare(start + i); break; }
      }
    }, Math.max(0, delay, (preview?.at ?? 0) + 260 - now));
  }

  // 锁屏、切换应用或从历史缓存恢复后，下一次点选应恢复为普通点歌。
  function suspend() {
    releasePreview();
    setInsert(false);
  }

  function visibilityChanged() {
    if (document.hidden) suspend();
    else prepareVisible();
  }

  // 只对下次点选生效。插播入口始终由当前电脑的能力决定，不在手机保存偏好。
  function setInsert(active: boolean) {
    if (active) releasePreview();
    insertHelp.hidden = !active;
    insertLabel.textContent = active ? '取消' : '插播';
    insert.setAttribute('aria-label', active ? '取消插播' : '插播一首（实验功能）');
    insert.setAttribute('aria-expanded', String(active));
    dialog.classList.toggle('is-inserting', active);
  }

  function clear() {
    cancelAnimationFrame(frame);
    centered = null;
    rows.replaceChildren();
    start = end = 0;
    lastKey = '';
  }

  function dismiss() {
    suspend();
    document.removeEventListener('visibilitychange', visibilityChanged);
    window.removeEventListener('pagehide', suspend);
    insert.hidden = true;
    window.removeEventListener('resize', resizeQueue);
    if (dialog.open) dialog.close();
    clear();
  }

  function row(song: QueueItem, index: number, token: string) {
    const number = h('span', { class: 'queue-index', 'aria-hidden': 'true' }, String(index + 1).padStart(2, '0'));
    const bars = h('span', { class: 'queue-bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'));
    const info = h('span', { class: 'queue-info' },
      h('strong', {}, song.title), h('span', {}, song.artist, ' · ', song.album));
    const item = h('button', { type: 'button', class: 'queue-row', 'data-id': song.id },
      number, bars, info, h('span', { class: 'queue-duration' }, clock(song.duration)),
      h('span', { class: 'queue-insert-action' }, '插播'));
    item.addEventListener('click', () => {
      if (!dialog.open || !item.isConnected || !queue?.canPlay || state.pending ||
          state.playback?.queue?.token !== token || queue.token !== token || song.id === queue.currentId) return;
      stopPreviewTimer();
      if (!insertHelp.hidden) {
        setInsert(false);
        if (queue.canInsert === true) handlers.onInsertQueueItem(token, song.id);
      } else handlers.onPlayQueueItem(token, song.id);
    });
    return h('li', {}, item);
  }

  function request(offset: number) {
    if (!queue || !state.playback?.queue || !dialog.open || state.queueLoading || offset < 0 || offset >= queue.total) return;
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
    if (!queue || !state.playback?.queue) return;
    const current = rows.children[queue.currentIndex - start];
    if (current) {
      const rect = current.getBoundingClientRect();
      const above = Math.max(0, Math.round((scroll.clientHeight / rect.height - 1) / 2));
      scroll.scrollTop += rect.top - scroll.getBoundingClientRect().top - above * rect.height - 6;
      centered = { id: queue.currentId, top: scroll.scrollTop };
    }
  }

  function resizeQueue() {
    // 收放地址栏或转屏时，只有仍停在定位点才重新居中，手动翻到的行保持原位。
    if (centered && centered.id === queue?.currentId && Math.abs(scroll.scrollTop - centered.top) < 1) center();
    nearEdge();
    prepareVisible();
  }

  function showCurrent() {
    if (!queue || !state.playback?.queue || !dialog.open) return;
    if (queue.currentIndex >= start && queue.currentIndex < end) { center(); return; }
    clear();
    before.hidden = after.hidden = true;
    requested = pageOf(queue.currentIndex);
    if (state.queuePage?.offset === requested) refresh();
    else handlers.onGetQueue(queue.token, requested);
  }

  function nearEdge() {
    if (!dialog.open || !queue || !rows.childElementCount || state.queueLoading || state.queueError ||
        state.pending?.queueItemId) return;
    if (start > 0 && scroll.scrollTop < 120) request(start - QUEUE_PAGE_SIZE);
    else if (end < queue.total && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 120) request(end);
  }

  function refresh() {
    if (!queue || !dialog.open) return;
    const firstPage = !rows.childElementCount;
    receive();
    const pendingId = state.pending?.queueItemId;
    const currentId = state.playback?.queue?.currentId;
    const playing = state.playback?.status === 'playing';
    const key = JSON.stringify([queue, currentId, playing, state.pending?.name, pendingId, state.error, state.queueError, state.queueLoading]);
    if (lastKey === key) return;
    lastKey = key;
    dialog.classList.toggle('is-playing', playing);
    locate.disabled = !currentId;
    insert.hidden = !currentId || !queue.canPlay || queue.canInsert !== true || !!state.pending;
    if (insert.hidden && !insertHelp.hidden) setInsert(false);
    for (const item of rows.querySelectorAll<HTMLButtonElement>('.queue-row')) {
      const active = item.dataset.id === currentId;
      item.setAttribute('aria-current', String(active));
      item.setAttribute('aria-disabled', String(active || !queue.canPlay || !!state.pending));
      item.classList.toggle('is-waiting', item.dataset.id === pendingId);
    }
    const error = state.queueError || state.error;
    count.textContent = !pendingId ? label.textContent :
      playing && currentId === pendingId ? '正在核对进度…' :
      state.pending?.name === 'insertQueueItem' ? '正在插播…' : '正在切歌…';
    const hint = error || (!pendingId && !queue.canPlay ? '当前队列仅可查看，暂时无法点歌' : '');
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
    before.disabled = after.disabled = !!loading || !currentId;
    if (firstPage && rows.childElementCount) {
      center();
      prepareVisible();
    }
    if (!pendingId && !canPreview()) releasePreview();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(nearEdge);
  }

  scroll.addEventListener('scroll', () => { nearEdge(); prepareVisible(); }, { passive: true });
  before.onclick = () => request(start - QUEUE_PAGE_SIZE);
  after.onclick = () => request(end);
  opener.onclick = () => {
    if (!queue || dialog.open) return;
    dialog.showModal();
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('pagehide', suspend);
    prepare(queue.currentIndex);
    window.addEventListener('resize', resizeQueue);
    showCurrent();
  };
  insert.onclick = () => {
    if (dialog.open && !insert.hidden && !state.pending && queue?.canPlay && queue.canInsert === true)
      setInsert(insertHelp.hidden);
    if (insertHelp.hidden) prepareVisible();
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
      // 刚打开列表时若首屏请求被中断，摘要恢复后需要补读。
      const resumeLoad = dialog.open && !state?.playback?.queue && !rows.childElementCount;
      const finished = state?.pending?.queueItemId && !next.pending?.queueItemId;
      state = next;
      if (finished) releasePreview();
      const previous = queue;
      const online = state.deviceOnline && !state.revoked && state.link === 'online';
      // 切歌间隙保留已打开的列表和滚动位置。缺少实时摘要时不高亮、不允许操作。
      if (online && dialog.open && previous && !state.playback?.queue &&
          state.pending?.queueItemId && (state.pending.queueToken === previous.token ||
            state.pending.queueNextToken === previous.token)) {
        refresh();
        return false;
      }
      queue = online ? state.playback?.queue ?? null : null;
      if (!queue) {
        if (previous) dismiss();
        return false;
      }
      if (!insertHelp.hidden && (queue.token !== previous?.token || queue.currentId !== previous.currentId ||
          queue.total !== previous.total)) setInsert(false);
      if (queue.total !== previous?.total) label.textContent = count.textContent = queue.total + ' 首';
      if (dialog.open && (resumeLoad || queue.token !== previous?.token || queue.total !== previous.total)) {
        releasePreview();
        clear();
        insert.hidden = true;
        queueMicrotask(showCurrent);
      } else refresh();
      return true;
    },
  };
}
