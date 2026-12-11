import { h, navigation, iconButton } from './ui';
import { ICON_CAMERA, ICON_CAMERA_OFF, ICON_ALERT, ICON_IMAGE, ICON_CODE } from './icons';

/** 页面内扫码；二维码只取绑定码，不跳转二维码中的任意网址。 */
export function pairingCodeFromQr(text: string, serverBase: string): string | null {
  const value = text.trim();
  const valid = (code: string | null) => code !== null && /^[A-HJ-NP-Z2-9]{18}$/.test(code) ? code : null;
  if (valid(value)) return value;
  try {
    const url = new URL(value);
    const trusted = new Set([window.location.origin, new URL(serverBase).origin]);
    if (!trusted.has(url.origin) || url.pathname !== '/' || url.username || url.password) return null;
    return valid(url.searchParams.get('pair'));
  } catch { return null; }
}

export function createScanner(serverBase: string, onCode: (code: string) => void, onCancel: () => void, onBack = onCancel) {
  const element = document.createElement('section');
  element.className = 'screen scanner-screen';
  const content = document.createElement('div');
  content.className = 'scanner-content';
  const title = document.createElement('h1');
  title.textContent = '扫描电脑二维码';
  const description = document.createElement('p');
  description.className = 'flow-description';
  description.textContent = '打开电脑客户端「设备管理」，对准绑定二维码。';
  const video = document.createElement('video');
  video.className = 'scanner-video';
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  const notice = document.createElement('p');
  notice.className = 'notice scanner-notice';
  notice.setAttribute('role', 'status');
  notice.textContent = '正在请求相机权限…';
  const resume = iconButton('重新打开相机', ICON_CAMERA);
  resume.hidden = true;
  const imageLabel = document.createElement('label');
  imageLabel.className = 'btn btn-secondary scanner-file';
  imageLabel.append(h('span', { class: 'ui-icon', html: ICON_IMAGE }), h('span', {}, '从相册识别'));
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/*';
  file.setAttribute('aria-label', '选择二维码图片');
  imageLabel.append(file);
  const cancel = iconButton('改用绑定码', ICON_CODE, true);
  const stateIcon = h('span', { class: 'scanner-state-icon ui-icon', html: ICON_CAMERA });
  const stateTitle = h('strong', {}, '正在开启相机');
  const overlay = h('div', { class: 'scanner-overlay' }, stateIcon, stateTitle, resume);
  const guides = h('div', { class: 'scanner-guides', 'aria-hidden': 'true' },
    ...Array.from({ length: 4 }, () => h('i')));
  const frame = h('div', { class: 'scanner-frame', 'data-state': 'starting' }, video, guides, overlay);
  content.append(h('div', { class: 'flow-heading' }, title, description), frame, notice,
    h('div', { class: 'flow-actions' }, imageLabel, cancel));
  element.append(navigation(() => { dispose(); onBack(); }), content);

  function feedback(message: string, failed = false) {
    notice.dataset.kind = failed ? 'error' : 'info';
    notice.replaceChildren(...(failed ? [h('span', { class: 'ui-icon', html: ICON_ALERT })] : []),
      h('span', {}, message));
  }

  // Presentation state only. Camera lifecycle, decoding and trust checks remain below.
  function showState(state: 'starting' | 'active' | 'paused' | 'denied' | 'unavailable' | 'error', message: string) {
    frame.dataset.state = state;
    const labels = { starting: '正在开启相机', active: '', paused: '相机已暂停', denied: '需要相机权限',
      unavailable: '相机不可用', error: '相机暂时无法开启' };
    stateTitle.textContent = labels[state];
    stateIcon.innerHTML = state === 'starting' ? '<span class="spinner"></span>'
      : state === 'paused' ? ICON_CAMERA_OFF : state === 'denied' ? ICON_CAMERA_OFF
        : state === 'error' || state === 'unavailable' ? ICON_ALERT : ICON_CAMERA;
    overlay.hidden = state === 'active';
    resume.hidden = state === 'starting' || state === 'active';
    feedback(message);
  }

  let disposed = false;
  let starting = false;
  let stream: MediaStream | null = null;
  let timer: number | null = null;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  function stopCamera() {
    stream?.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  }
  function dispose() {
    disposed = true;
    stopCamera();
    window.removeEventListener('pagehide', onPageHide);
    document.removeEventListener('visibilitychange', onVisibility);
  }
  function pauseCamera() {
    stopCamera();
    showState('paused', '相机已暂停。可重新打开，或从相册选择二维码。');
  }
  function onPageHide() { pauseCamera(); }
  function onVisibility() {
    if (document.hidden) pauseCamera();
  }
  function accept(text: string): boolean {
    const code = pairingCodeFromQr(text, serverBase);
    if (!code) {
      feedback('这不是当前服务的绑定二维码，请重新对准或选择另一张图片。', true);
      return false;
    }
    dispose();
    onCode(code);
    return true;
  }
  async function decode(source: CanvasImageSource, width: number, height: number) {
    if (!context || disposed || !width || !height) return null;
    const scale = Math.min(1, 1200 / Math.max(width, height));
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const { default: jsQR } = await import('jsqr');
    if (disposed) return null;
    return jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'attemptBoth' })?.data ?? null;
  }
  async function tick() {
    if (disposed || !stream) return;
    try {
      const text = await decode(video, video.videoWidth, video.videoHeight);
      if (text && accept(text)) return;
    } catch {
      feedback('相机画面暂时无法识别，可以选择二维码图片或使用绑定码。', true);
    }
    if (!disposed && stream) timer = window.setTimeout(() => void tick(), 200);
  }
  async function start() {
    if (disposed || starting) return;
    starting = true;
    showState('starting', '正在请求相机权限，请在系统提示中允许访问。');
    if (!navigator.mediaDevices?.getUserMedia) {
      showState('unavailable', '当前环境无法打开网页相机，请在 Safari 中打开，或从相册选择二维码。');
      resume.hidden = true;
      starting = false;
      return;
    }
    try {
      const acquired = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (disposed || document.hidden) { acquired.getTracks().forEach((track) => track.stop()); return; }
      stream = acquired;
      video.srcObject = stream;
      await video.play();
      if (disposed) return;
      showState('active', '将二维码放入框内，识别后自动继续。');
      void tick();
    } catch (error) {
      stopCamera();
      if (disposed) return;
      const name = error instanceof DOMException ? error.name : '';
      const message = name === 'NotAllowedError'
        ? '未获得相机权限。可在浏览器设置中允许相机，或选择二维码图片。'
        : name === 'NotFoundError' ? '没有找到可用相机，可以选择二维码图片。'
          : '相机暂时无法打开，可以选择二维码图片或使用绑定码。';
      showState(name === 'NotAllowedError' ? 'denied' : name === 'NotFoundError' ? 'unavailable' : 'error', message);
    } finally { starting = false; }
  }
  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    if (!selected || disposed) return;
    void (async () => {
      if (selected.size > 15 * 1024 * 1024) { feedback('图片较大，请选择小于 15 MB 的二维码图片。', true); return; }
      const url = URL.createObjectURL(selected);
      try {
        const image = new Image();
        await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('image')); image.src = url; });
        const text = await decode(image, image.naturalWidth, image.naturalHeight);
        if (!disposed && (!text || !accept(text))) feedback('未找到有效的绑定二维码，请选择清晰、完整的二维码图片。', true);
      } catch { if (!disposed) feedback('无法读取这张图片，请换一张图片或使用绑定码。', true); }
      finally { URL.revokeObjectURL(url); file.value = ''; }
    })();
  });
  cancel.addEventListener('click', () => { dispose(); onCancel(); });
  resume.addEventListener('click', () => { stopCamera(); void start(); });
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);
  return { element, start, dispose };
}
