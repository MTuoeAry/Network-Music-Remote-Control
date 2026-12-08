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

export function createScanner(serverBase: string, onCode: (code: string) => void, onCancel: () => void) {
  const element = document.createElement('section');
  element.className = 'screen scanner-screen';
  const content = document.createElement('div');
  content.className = 'center';
  const title = document.createElement('h1');
  title.textContent = '扫描电脑二维码';
  const description = document.createElement('p');
  description.textContent = '将电脑客户端的绑定二维码放入取景框。';
  const video = document.createElement('video');
  video.className = 'scanner-video';
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  const notice = document.createElement('p');
  notice.className = 'notice scanner-notice';
  notice.setAttribute('role', 'status');
  notice.textContent = '正在请求相机权限…';
  const resume = document.createElement('button');
  resume.className = 'btn btn-secondary';
  resume.textContent = '重新打开相机';
  resume.hidden = true;
  const imageLabel = document.createElement('label');
  imageLabel.className = 'btn btn-secondary scanner-file';
  imageLabel.textContent = '识别二维码图片';
  const file = document.createElement('input');
  file.type = 'file';
  file.accept = 'image/*';
  file.setAttribute('aria-label', '选择二维码图片');
  imageLabel.append(file);
  const cancel = document.createElement('button');
  cancel.className = 'btn btn-secondary';
  cancel.textContent = '改用绑定码';
  content.append(title, description, video, notice, resume, imageLabel, cancel);
  element.append(content);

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
    notice.textContent = '相机已暂停，可重新打开，或选择二维码图片。';
    resume.hidden = false;
  }
  function onPageHide() { pauseCamera(); }
  function onVisibility() {
    if (document.hidden) pauseCamera();
  }
  function accept(text: string): boolean {
    const code = pairingCodeFromQr(text, serverBase);
    if (!code) {
      notice.textContent = '这不是当前电脑服务的绑定二维码，请重新对准或选择另一张图片。';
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
      notice.textContent = '相机画面暂时无法识别，可以选择二维码图片或使用绑定码。';
    }
    if (!disposed && stream) timer = window.setTimeout(() => void tick(), 200);
  }
  async function start() {
    if (disposed || starting) return;
    starting = true;
    resume.hidden = true;
    notice.textContent = '正在请求相机权限…';
    if (!navigator.mediaDevices?.getUserMedia) {
      notice.textContent = '当前环境无法打开网页相机，请在 Safari 中打开，或选择二维码图片。';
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
      notice.textContent = '请对准电脑上的二维码，识别后会自动连接。';
      void tick();
    } catch (error) {
      stopCamera();
      if (disposed) return;
      const name = error instanceof DOMException ? error.name : '';
      notice.textContent = name === 'NotAllowedError'
        ? '未获得相机权限。可在浏览器设置中允许相机，或选择二维码图片。'
        : name === 'NotFoundError' ? '没有找到可用相机，可以选择二维码图片。'
          : '相机暂时无法打开，可以选择二维码图片或使用绑定码。';
      resume.hidden = false;
    } finally { starting = false; }
  }
  file.addEventListener('change', () => {
    const selected = file.files?.[0];
    if (!selected || disposed) return;
    void (async () => {
      if (selected.size > 15 * 1024 * 1024) { notice.textContent = '图片较大，请选择小于 15 MB 的二维码图片。'; return; }
      const url = URL.createObjectURL(selected);
      try {
        const image = new Image();
        await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('image')); image.src = url; });
        const text = await decode(image, image.naturalWidth, image.naturalHeight);
        if (!disposed && (!text || !accept(text))) notice.textContent = '未找到有效的绑定二维码，请选择清晰、完整的二维码图片。';
      } catch { if (!disposed) notice.textContent = '无法读取这张图片，请换一张图片或使用绑定码。'; }
      finally { URL.revokeObjectURL(url); file.value = ''; }
    })();
  });
  cancel.addEventListener('click', () => { dispose(); onCancel(); });
  resume.addEventListener('click', () => { stopCamera(); void start(); });
  window.addEventListener('pagehide', onPageHide);
  document.addEventListener('visibilitychange', onVisibility);
  return { element, start, dispose };
}
