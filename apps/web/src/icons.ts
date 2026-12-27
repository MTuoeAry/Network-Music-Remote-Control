/**
 * 图标内联 SVG，避免额外请求并保证着色一致。
 * 线性风格、2px 描边观感，24px 网格。
 */

export const ICON_PREV = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h2v14H6zM20 5.5v13a.5.5 0 0 1-.8.4L9 12.4v-.8l10.2-6.5a.5.5 0 0 1 .8.4z"/></svg>`;

export const ICON_NEXT = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5.5v13a.5.5 0 0 0 .8.4L15 12.4v-.8L4.8 5.1a.5.5 0 0 0-.8.4z"/></svg>`;

export const ICON_PLAY = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.2v13.6a.6.6 0 0 0 .92.5l10.6-6.8a.6.6 0 0 0 0-1L8.92 4.7A.6.6 0 0 0 8 5.2z"/></svg>`;

export const ICON_PAUSE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>`;

export const ICON_VOLUME = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5a.5.5 0 0 0 .5.5H8l4.2 3.6a.5.5 0 0 0 .8-.4V5.8a.5.5 0 0 0-.8-.4L8 9H4.5a.5.5 0 0 0-.5.5zM15.5 9.2a.7.7 0 0 1 1 0 4 4 0 0 1 0 5.6.7.7 0 0 1-1-1 2.6 2.6 0 0 0 0-3.6.7.7 0 0 1 0-1z"/></svg>`;

export const ICON_MUTED = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5a.5.5 0 0 0 .5.5H8l4.2 3.6a.5.5 0 0 0 .8-.4V5.8a.5.5 0 0 0-.8-.4L8 9H4.5a.5.5 0 0 0-.5.5zM15.3 9.3a.7.7 0 0 1 1 0L17.5 10.5l1.2-1.2a.7.7 0 0 1 1 1l-1.2 1.2 1.2 1.2a.7.7 0 0 1-1 1l-1.2-1.2-1.2 1.2a.7.7 0 0 1-1-1l1.2-1.2-1.2-1.2a.7.7 0 0 1 0-1z"/></svg>`;

export const ICON_MUSIC = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 17.5a2.5 2.5 0 1 1-1.5-2.3V6.2a.8.8 0 0 1 .6-.8l8-2a.8.8 0 0 1 1 .8v10.3a2.5 2.5 0 1 1-1.5-2.3V6.4L9 8z"/></svg>`;

const line = (paths: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
export const ICON_BACK = line('<path d="m14 6-6 6 6 6"/>');
export const ICON_SCAN = line('<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m8 0h3a2 2 0 0 0 2-2v-3M3 12h18"/>');
export const ICON_CODE = line('<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 9h.01M11 9h.01M15 9h2M7 13h.01M11 13h.01M15 13h2M7 16h10"/>');
export const ICON_IMAGE = line('<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/>');
export const ICON_CAMERA = line('<path d="m8 5 1-2h6l1 2h3a2 2 0 0 1 2 2v12H3V7a2 2 0 0 1 2-2z"/><circle cx="12" cy="12" r="4"/>');
export const ICON_CAMERA_OFF = line('<path d="m3 3 18 18M9 3h6l1 2h3a2 2 0 0 1 2 2v9M6 5H5a2 2 0 0 0-2 2v12h14M9 9a4 4 0 0 0 6 6"/>');
export const ICON_LOCK = line('<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>');
export const ICON_MONITOR = line('<rect x="3" y="3" width="18" height="13" rx="3"/><path d="M12 16v5M8 21h8"/>');
export const ICON_ALERT = line('<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/>');
export const ICON_CLOSE = line('<path d="m6 6 12 12M6 18 18 6"/>');

/** A small connection illustration using the existing three-bar waveform mark. */
export const CONNECTION_VISUAL = `<svg class="connection-visual" viewBox="0 0 320 184" fill="none" aria-hidden="true">
  <rect class="connection-surface" x="24" y="24" width="210" height="126" rx="14"/>
  <path class="connection-line" d="M25 126h208M129 151v16m-29 1h58"/>
  <g class="connection-wave"><path d="M105 69v22m24-36v50m24-36v22"/></g>
  <path class="connection-path" d="M238 78h28v20"/>
  <rect class="connection-phone" x="234" y="91" width="62" height="86" rx="12"/>
  <path class="connection-line" d="M258 100h14m-14 67h14"/>
  <path class="connection-wave" d="M254 128v9m11-17v25m11-17v9"/>
</svg>`;

// 互斥模式共用一个位置，箭头内的数字 1 只在单曲循环时出现。
const loop = '<path d="M16 5H9a7 7 0 0 0 0 14h6a7 7 0 0 0 7-7"/><path d="m14 2 3 3-3 3"/>';
export const MODE_ICONS = {
  off: line('<path d="M3 6h12M3 12h18M3 18h12m3-9 3 3-3 3"/>'),
  all: line(loop),
  one: line(loop + '<path d="m10.5 10 1.8-1.3V15"/>'),
  shuffle: line('<path d="M3 6h1c7 0 8 12 15 12h2m-3-3 3 3-3 3M3 18h1c2.4 0 4-1.3 5.5-3.1M14.6 9c1.5-1.8 3-3 5.4-3h1m-3-3 3 3-3 3"/>'),
};
export const ICON_MOON = line('<path d="M20.7 14.1A9 9 0 0 1 9.9 3.3a9 9 0 1 0 10.8 10.8Z"/>');
