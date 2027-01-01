import type { Command } from '@nmrc/protocol';

// The cloud has already pinned this offer to the authenticated socket. Never use
// external ICE servers, relay candidates, media tracks, or local HTTP endpoints.
function localOffer(sdp: string): boolean {
  if (!sdp || sdp.length > 12288) return false;
  const lines = sdp.split(/\r?\n/);
  const media = lines.filter(line => line.startsWith('m='));
  const hosts = lines.filter(line => line.startsWith('a=candidate:'));
  return media.length === 1 && media[0]?.startsWith('m=application ') === true && hosts.length > 0 &&
    hosts.every(line => {
      const fields = line.split(' ');
      const ip = fields[4]?.split('.').map(Number);
      return fields[2]?.toLowerCase() === 'udp' && fields[7] === 'host' &&
        ip?.length === 4 && ip.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
        (ip[0] === 10 || ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31 || ip[0] === 192 && ip[1] === 168);
    });
}

const basic = new Set(['play','pause','playPause','next','previous','toggleMute','setVolume']);
const OPEN_TIMEOUT_MS = 6_000;
const PING_INTERVAL_MS = 2_000;
const PONG_FRESH_MS = 4_000;
const PONG_STALE_MS = 4_500;
const RETRY_BASE_MS = 1_500;
const RETRY_MAX_MS = 30_000;

export class LanLink {
  private pc?: RTCPeerConnection;
  private channel?: RTCDataChannel;
  private id?: string;
  private openTimer?: number;
  private pingTimer?: number;
  private retryTimer?: number;
  private requested = false;
  private lastPong = 0;
  private retryAttempt = 0;

  constructor(private signal: (message: unknown) => boolean,
              private receive: (data: string) => void,
              private onChange?: () => void) {}

  handle(msg: { type: string; peerId?: string; sdp?: string }): void {
    if (msg.type === 'lan.close') {
      if (!this.id || msg.peerId === this.id) {
        // The desktop or relay closed this channel. Retry with backoff while cloud stays online.
        if (this.requested || this.pc || this.channel) this.fail(false);
        else if (!document.hidden) this.scheduleRetry();
      }
      return;
    }
    if (document.hidden || typeof RTCPeerConnection === 'undefined') return;
    if (msg.type === 'lan.available') {
      if (this.pc) return;
      this.cancelRetry();
      if (this.requested) {
        // The relay advertises availability only when it has no pending offer for us.
        window.clearTimeout(this.openTimer);
        this.openTimer = undefined;
        this.requested = false;
      }
      this.retryAttempt = 0;
      this.open();
    } else if (msg.type === 'lan.offer' && this.requested && !this.pc &&
               typeof msg.peerId === 'string' && typeof msg.sdp === 'string') {
      this.id = msg.peerId;
      void this.answer(msg.sdp);
    }
  }

  private open(): void {
    if (document.hidden || typeof RTCPeerConnection === 'undefined' ||
        this.requested || this.pc || this.channel) return;
    if (!this.signal({type:'mobile.lan.open'})) return;
    this.requested = true;
    this.openTimer = window.setTimeout(() => {
      this.openTimer = undefined;
      if (this.requested && !this.pc) this.fail();
    }, OPEN_TIMEOUT_MS);
  }

  private async answer(sdp: string): Promise<void> {
    let pc: RTCPeerConnection | undefined;
    try {
      if (!localOffer(sdp)) return this.fail();
      pc = this.pc = new RTCPeerConnection({iceServers: []});
      const connection = pc;
      connection.onconnectionstatechange = () => {
        if (connection === this.pc && ['failed','disconnected','closed'].includes(connection.connectionState)) this.fail();
      };
      connection.ondatachannel = ({channel}) => {
        if (connection !== this.pc || channel.label !== 'orange.lan.v1' || this.channel) {
          channel.close();
          if (connection === this.pc) this.fail(false);
          return;
        }
        this.channel = channel;
        channel.onerror = channel.onclose = () => { if (connection === this.pc) this.fail(); };
        channel.onmessage = event => {
          if (connection !== this.pc || document.hidden || typeof event.data !== 'string' || event.data.length > 16384) return;
          if (event.data === 'pong') {
            this.lastPong = performance.now();
            this.onChange?.();
          } else if (this.lastPong) this.receive(event.data);
        };
        channel.onopen = () => {
          if (connection !== this.pc) return;
          window.clearTimeout(this.openTimer);
          this.openTimer = undefined;
          const opened = performance.now();
          const ping = () => {
            if (connection !== this.pc) return;
            if (document.hidden || performance.now() - (this.lastPong || opened) > PONG_STALE_MS) return this.fail();
            if (this.lastPong && performance.now() - opened > 8_000) this.retryAttempt = 0;
            try { channel.send('ping'); } catch { return this.fail(); }
            this.pingTimer = window.setTimeout(ping, PING_INTERVAL_MS);
          };
          ping();
        };
      };
      await connection.setRemoteDescription({type:'offer',sdp});
      if (this.pc !== connection) return;
      const answer = await connection.createAnswer();
      if (this.pc !== connection) return;
      await connection.setLocalDescription(answer);
      if (this.pc !== connection) return;
      // The browser initiates connectivity checks. Do not copy any phone addresses to signaling.
      const safe = answer.sdp?.split(/\r?\n/).filter(l => !l.startsWith('a=candidate:'))
        .map(l => l.startsWith('c=') ? 'c=IN IP4 0.0.0.0' : l).join('\r\n');
      if (!safe || !this.signal({type:'mobile.lan.answer',peerId:this.id,sdp:safe})) this.fail();
    } catch (error) {
      if (!this.pc || this.pc === pc) {
        const denied = (error instanceof DOMException &&
          ['NotAllowedError', 'SecurityError'].includes(error.name)) ||
          (error instanceof Error && /permission|not allowed/i.test(error.message));
        this.fail(true, !denied);
      }
    }
  }

  /**
   * 发包与排查面板共用的可用性判定：通道已打开、连接完成，且最近的 pong 足够新。
   * 仅协商成功但没有近期 pong 的通道不算可用，也不会在面板里显示为直连。
   */
  health(): { connected: boolean; pongAgeMs: number | null } {
    const pongAgeMs = this.lastPong ? performance.now() - this.lastPong : null;
    const connected = !document.hidden && this.channel?.readyState === 'open' &&
      this.pc?.connectionState === 'connected' && pongAgeMs !== null && pongAgeMs <= PONG_FRESH_MS;
    return { connected, pongAgeMs };
  }

  // Never replay a command after the data channel accepted it: a dropped
  // confirmation must not turn one tap on Next into two skips.
  tryCommand(command: Command): boolean {
    const channel = this.channel;
    if (!basic.has(command.name) || !channel || !this.health().connected) return false;
    try {
      channel.send(JSON.stringify({type:'mobile.command',command}));
      return true;
    } catch {
      this.fail();
      return false;
    }
  }

  private reset(): void {
    window.clearTimeout(this.openTimer);
    window.clearTimeout(this.pingTimer);
    this.openTimer = undefined;
    this.pingTimer = undefined;
    const {pc, channel} = this;
    this.pc = this.channel = this.id = undefined;
    this.requested = false;
    this.lastPong = 0;
    channel?.close();
    try { pc?.close(); } catch {}
    this.onChange?.();
  }

  private cancelRetry(): void {
    if (this.retryTimer === undefined) return;
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  // 普通失败持续按退避重试（上限 30 秒）：换到蜂窝后多次失败不能就此永久放弃直连，
  // 否则切回同一 Wi-Fi 时永远不会自动恢复。权限被拒绝由 fail(..., retry:false) 停止重试。
  private scheduleRetry(): void {
    if (document.hidden || this.retryTimer !== undefined || typeof RTCPeerConnection === 'undefined') return;
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(this.retryAttempt, 5));
    this.retryAttempt++;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = undefined;
      if (!document.hidden && !this.requested && !this.pc && !this.channel) this.open();
    }, delay);
  }

  /**
   * 立即重新尝试直连：重置退避、释放旧链路（如有）并重新申请协商。
   * 用于换网或回到前台且当前没有可用直连时；调用方需已排除隐藏状态。
   */
  rearm(): void {
    if (document.hidden || typeof RTCPeerConnection === 'undefined') return;
    const id = this.id;
    const active = this.requested || !!this.pc || !!this.channel;
    this.retryAttempt = 0;
    this.cancelRetry();
    this.reset();
    if (active) this.signal({ type: 'mobile.lan.close', ...(id ? { peerId: id } : {}) });
    this.open();
  }

  // Internal failure: release any relay-side reservation, then retry with backoff.
  private fail(notify = true, retry = true): void {
    if (!this.requested && !this.pc && !this.channel) return;
    const id = this.id;
    this.reset();
    if (notify) this.signal({type:'mobile.lan.close', ...(id ? {peerId:id} : {})});
    if (retry) this.scheduleRetry();
    else this.cancelRetry();
  }

  // External close (hidden, revoked, offline, unbind): stop retrying until a fresh offer arrives.
  close(notify = true): void {
    this.cancelRetry();
    this.retryAttempt = 0;
    const active = this.requested || !!this.pc || !!this.channel;
    const id = this.id;
    this.reset();
    if (notify && active) this.signal({type:'mobile.lan.close', ...(id ? {peerId:id} : {})});
  }
}
