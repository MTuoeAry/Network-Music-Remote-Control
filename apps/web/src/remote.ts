/**
 * 移动端连接与状态管理。
 *
 * 核心约束（对应需求验收）：
 * - 状态以桌面端为唯一事实来源，本地绝不乐观更新。
 *   发出指令后界面进入等待态，收到桌面端真实状态后才更新数据。
 * - 断线显示离线或重连状态，恢复后自动同步当前状态。
 * - 授权被撤销时清除本地凭证并回到绑定引导。
 */

import {
  PROTOCOL_VERSION,
  QUEUE_PAGE_SIZE,
  WS_SUBPROTOCOL,
  parseServerMessage,
  queuePageMatchesState,
  type Command,
  type CommandName,
  type PlaybackState,
  type QueuePage,
  type ServerMessage,
} from '@nmrc/protocol';

import { loadBinding, saveBinding, clearBinding, persistBindingCookie } from './storage';
import { LanLink } from './lan';
import { saveTimerMinutes } from './timer-preferences';
import { cloudRequest, pairCloud, restoreCloudSession } from './cloud-session';
import type { ClearReason, DiagnosticsStatus, DiagRecorder } from './diag';

// 手机通过局域网 HTTP 打开本地中继时，浏览器可能只提供 getRandomValues。
// 协议只要求独立的非空指令编号；此处不生成或存储绑定凭证。
function newCommandId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** 连接状态。 */
export type LinkState = 'idle' | 'connecting' | 'online' | 'reconnecting' | 'offline';

/** 指令等待态。 */
export interface PendingCommand {
  commandId: string;
  name: CommandName;
  startedAt: number;
  /** 音量指令的目标值，用于等待期间保持滑块位置，避免回弹。 */
  volume?: number;
  minutes?: number;
  /** Timer-only updates may reuse the latest playback snapshot; those cannot confirm a new player command. */
  baselineSeq?: number;
  position?: number;
  seekToken?: string;
  seekConfirmed?: boolean;
  queueToken?: string;
  queueTotal?: number;
  /** 插播可把目标移到原曲后面。仅接受一次对应的队列换版。 */
  queueOriginId?: string;
  queueNextToken?: string;
  queueItemId?: string;
  queueConfirmed?: boolean;
  baselineTrack?: PlaybackState['track'];
  baselineMuted?: boolean;
  baselineStatus?: PlaybackState['status'];
  repeatMode?: Command['repeatMode'];
  shuffleEnabled?: boolean;
}

/** 指令确认超时（毫秒）。超时后恢复按钮可点并提示未确认。 */
const COMMAND_CONFIRM_TIMEOUT_MS = 1500;
const QUEUE_LOAD_TIMEOUT_MS = 8_000;
const QUEUE_PLAY_TIMEOUT_MS = 25_000;

function isQueuePlayback(name?: CommandName): boolean {
  return name === 'playQueueItem' || name === 'insertQueueItem';
}

/** 重连退避上限。 */
const MAX_RECONNECT_DELAY_MS = 10_000;

/** 服务端每 25 秒发一次心跳；超过该时长没有任何消息即认为连接已死（半开）。 */
const DEAD_SOCKET_MS = 45_000;

/** 握手超时：超过该时长仍停在 CONNECTING 就丢弃重建。 */
const CONNECT_TIMEOUT_MS = 8_000;

/** 看门狗巡检间隔。 */
const WATCHDOG_INTERVAL_MS = 5_000;

/** 换网或回前台后探测旧连接的等待时间；超时没有任何下行帧即重建。 */
const SOCKET_PROBE_TIMEOUT_MS = 1_600;

export interface RemoteState {
  /** 连接状态。 */
  link: LinkState;
  /** 设备是否在线（桌面端连接存在）。 */
  deviceOnline: boolean;
  /** 设备名称。 */
  deviceName: string | null;
  /** 最新播放状态。null 表示尚未收到。 */
  playback: PlaybackState | null;
  /** 仅保留最后收到的一页，读取队列不会占用播放控制的等待态。 */
  queuePage?: QueuePage | null;
  queueLoading?: boolean;
  queueError?: string | null;
  /** 等待确认的指令；非 null 时对应按钮显示等待态。 */
  pending: PendingCommand | null;
  /** 最近一次错误提示。 */
  error: string | null;
  /** 授权已失效，需要重新绑定。 */
  revoked: boolean;
  /** 当前控制通道：仅直连通道已打开且近期有 pong 时为 lan，其余可控状态为 cloud；不可控时为 null。 */
  transport: 'lan' | 'cloud' | null;
}

type Listener = (state: RemoteState) => void;

export class RemoteClient {
  private socket: WebSocket | null = null;
  /** 当前 socket 的创建时间，用于判断握手是否卡死。 */
  private socketCreatedAt = 0;
  private socketGeneration = 0;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private pendingTimer: number | null = null;
  private queueRequest: { commandId: string; token: string; offset: number; timer: number } | null = null;
  private errorTimer: number | null = null;
  private watchdogTimer: number | null = null;
  private watchersInstalled = false;
  /** 最近一次收到服务端消息的时间，用于识别半开连接。 */
  private lastMessageAt = 0;
  private messageCount = 0;
  private updating = false;
  private destroyed = false;
  private cloudHeartbeat: number | null = null;
  private cloudEpoch: number | null = null;
  /** Epoch/device that produced the current playback snapshot, for seq comparisons. */
  private playbackEpoch: number | null = null;
  private playbackDeviceId: string | null = null;
  private currentDeviceId: string | null = null;
  private lanReady = false;
  private lan?: LanLink;
  private diag?: DiagRecorder;

  /** 仅用于 ?diag=1 的排查面板；不参与控制、授权或连接判断。 */
  attachDiagnostics(diag: DiagRecorder | undefined): void {
    this.diag = diag;
  }

  /** 排查面板用：当前连接与直连可用性，直连口径与发包判定一致。 */
  diagnosticsStatus(): DiagnosticsStatus {
    const health = this.lan?.health();
    return {
      link: this.state.link,
      deviceOnline: this.state.deviceOnline,
      lan: { connected: health?.connected ?? false, pongAgeMs: health?.pongAgeMs ?? null },
    };
  }

  private resetLan(clearReady = true): void {
    this.lan?.close();
    this.lan = undefined;
    if (clearReady) this.lanReady = false;
  }

  private openLan(): void {
    if (!this.lanReady || this.cloudEpoch === null || document.hidden) return;
    if (!this.lan) {
      const link = new LanLink(frame => this.send(frame), data => this.receiveLan(link, data),
        () => this.refreshTransport());
      this.lan = link;
    }
    this.lan.handle({ type: 'lan.available' });
  }

  private acceptLanAvailable(raw: { epoch?: unknown }): void {
    if (raw.epoch !== undefined) {
      if (typeof raw.epoch !== 'number' || !Number.isSafeInteger(raw.epoch) || raw.epoch < 1) return;
      // A ready notice for an older desktop epoch must not re-open direct control.
      if (this.cloudEpoch !== null && raw.epoch < this.cloudEpoch) return;
      this.lanReady = true;
      if (this.cloudEpoch !== raw.epoch) {
        this.applyConnectionEpoch(raw.epoch);
        return;
      }
    } else {
      this.lanReady = true;
      // Without an epoch on the notice, wait for the first valid snapshot before opening.
      if (this.cloudEpoch === null) return;
    }
    this.openLan();
  }

  private receiveLan(link: LanLink, data: string): void {
    if (this.destroyed || this.state.revoked || !this.state.deviceOnline ||
        this.state.link !== 'online' || this.lan !== link ||
        this.socket?.readyState !== WebSocket.OPEN) return;
    try {
      const frame = JSON.parse(data);
      if (this.cloudEpoch === null || frame.epoch !== this.cloudEpoch ||
          (frame.type !== 'command.result' && frame.type !== 'state.update')) return;
      const message = this.parse(data);
      if (message) this.handleMessage(message, this.cloudEpoch);
    } catch { /* A malformed data channel message cannot affect the relay. */ }
  }

  private applyConnectionEpoch(epoch: number): void {
    if (this.cloudEpoch === epoch) return;
    if (this.cloudEpoch !== null) {
      // A real desktop-session change invalidates the old snapshot, pending command and channel.
      this.resetLan(false);
      this.clearPending();
      this.playbackEpoch = null;
      this.playbackDeviceId = null;
      this.update({ playback: null });
    }
    // First valid initialization (null -> epoch) must keep a ready notice that arrived earlier.
    this.cloudEpoch = epoch;
    if (this.lanReady) this.openLan();
  }

  private acceptCloudStateEpoch(raw: { epoch?: unknown }): boolean {
    if (raw.epoch === undefined) return true;
    if (typeof raw.epoch !== 'number' || !Number.isSafeInteger(raw.epoch) || raw.epoch < 1) return false;
    if (this.cloudEpoch === null || raw.epoch > this.cloudEpoch) {
      // Legacy relays may announce the epoch with the first state; a desktop reconnect
      // increments the epoch on the same phone socket and resets the previous snapshot.
      this.applyConnectionEpoch(raw.epoch);
      return true;
    }
    return this.cloudEpoch === raw.epoch;
  }

  private applyDevice(deviceId: string): void {
    if (this.currentDeviceId === deviceId) return;
    if (this.currentDeviceId !== null) {
      // Another computer: never compare its snapshots, queue or pending command with the old one.
      this.resetLan();
      this.clearPending();
      this.playbackEpoch = null;
      this.playbackDeviceId = null;
      this.update({ playback: null });
    }
    this.currentDeviceId = deviceId;
  }

  private cloudClockOffset = 0;

  private state: RemoteState = {
    link: 'idle',
    deviceOnline: false,
    deviceName: null,
    playback: null,
    queuePage: null,
    queueLoading: false,
    queueError: null,
    pending: null,
    error: null,
    revoked: false,
    transport: null,
  };

  private readonly listeners = new Set<Listener>();

  constructor(private readonly serverBase: string, private readonly cloud = false) {}

  async restoreSession(): Promise<void> {
    if (this.cloud) await restoreCloudSession(this.serverBase);
  }

  /** 订阅状态变化。 */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private update(patch: Partial<RemoteState>): void {
    this.updating = true;
    try {
      this.applyUpdate(patch);
    } finally {
      this.updating = false;
    }
  }

  private applyUpdate(patch: Partial<RemoteState>): void {
    if ((patch.link && patch.link !== 'online') || patch.deviceOnline === false || patch.revoked)
      this.resetLan();
    const disconnected = (patch.link !== undefined && patch.link !== 'online') ||
      patch.deviceOnline === false || patch.revoked || patch.playback === null;
    const queue = this.state.playback?.queue;
    const queueChanged = patch.playback !== undefined &&
      (patch.playback?.queue?.token !== queue?.token || patch.playback?.queue?.total !== queue?.total);
    if (disconnected || queueChanged) {
      this.clearQueueRequest();
      patch.queuePage = null;
      patch.queueLoading = false;
      patch.queueError = null;
      // 重连后必须先收到新快照，不能沿用断线前的队列。
      if (disconnected && patch.playback === undefined && this.state.playback?.queue) {
        patch.playback = { ...this.state.playback, queue: null };
      }
    }
    const pending = this.state.pending;
    // 切歌时媒体会话可能暂时没有队列摘要。此时停止分页，但仍等原指令的回执和真实播放状态。
    // 对比发出指令时的版本，即使中间缺了一帧也能识别真正换了队列或播放器。
    const next = patch.playback;
    let invalidated = false;
    if (pending && isQueuePlayback(pending.name) && next) {
      const list = next.queue;
      invalidated = next.player != null && next.player.id !== 'cloudmusic';
      if (list && !invalidated) {
        if (list.total !== pending.queueTotal) invalidated = true;
        else if (pending.name === 'playQueueItem') invalidated = list.token !== pending.queueToken;
        else if (list.currentId !== pending.queueOriginId && list.currentId !== pending.queueItemId) invalidated = true;
        else if (pending.queueNextToken) invalidated = list.token !== pending.queueNextToken;
        else if (list.token !== pending.queueToken) {
          // 桌面会另行核对完整顺序。插播时可能先收到新版队列，稍后才读到目标歌曲。
          patch.pending = { ...pending, queueNextToken: list.token };
        }
      }
    }
    if (invalidated || (disconnected && (pending?.name === 'seek' || isQueuePlayback(pending?.name)))) {
      if (pending) this.diag?.cleared(pending.commandId, 'cancelled');
      if (this.pendingTimer !== null) window.clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
      patch.pending = null;
    }
    if (patch.playback === null) {
      this.playbackEpoch = null;
      this.playbackDeviceId = null;
    }
    this.state = { ...this.state, ...patch };
    if (patch.transport === undefined) {
      const s = this.state;
      const next: 'lan' | 'cloud' | null = s.link === 'online' && s.deviceOnline && !s.revoked
        ? (this.lan?.health().connected ? 'lan' : 'cloud') : null;
      if (next !== s.transport) this.state = { ...s, transport: next };
    }
    for (const listener of this.listeners) listener(this.state);
  }

  /** 直连健康状态变化时更新通道提示；只反映真实可用通道，不预测。 */
  private refreshTransport(): void {
    if (this.destroyed || this.updating) return;
    const state = this.state;
    const next: 'lan' | 'cloud' | null =
      state.link === 'online' && state.deviceOnline && !state.revoked
        ? (this.lan?.health().connected ? 'lan' : 'cloud') : null;
    if (next !== state.transport) this.update({ transport: next });
  }

  /** 换网/回前台后云端仍在线但直连不可用时，立即重新协商；直连健康时不动。 */
  private rearmLan(): void {
    if (!this.cloud || !this.lanReady || this.state.link !== 'online' ||
        !this.state.deviceOnline || this.state.revoked || document.hidden) return;
    if (this.lan?.health().connected) return;
    if (!this.lan) {
      this.openLan();
      return;
    }
    this.lan.rearm();
  }

  /** 旧连接可能因换网变半开：发送心跳并要求限期内有任意下行帧，否则立即重建。 */
  private probeSocket(): void {
    const ws = this.socket;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const generation = this.socketGeneration;
    const before = this.messageCount;
    if (!this.send({ type: 'cloud.ping' })) return;
    window.setTimeout(() => {
      if (this.destroyed || this.socket !== ws || this.socketGeneration !== generation ||
          this.state.revoked || this.state.link !== 'online') return;
      if (this.messageCount > before) return;
      this.discardSocket();
      this.update({ link: 'reconnecting' });
      this.reconnectNow();
    }, SOCKET_PROBE_TIMEOUT_MS);
  }

  getState(): RemoteState {
    return this.state;
  }

  /**
   * 设置并自动清除错误提示。
   * 之前错误会一直留在界面上，直到下次握手才消失，看起来像卡死。
   */
  private setError(message: string | null): void {
    if (this.errorTimer !== null) {
      window.clearTimeout(this.errorTimer);
      this.errorTimer = null;
    }
    this.update({ error: message });
    if (message === null) return;

    this.errorTimer = window.setTimeout(() => {
      this.errorTimer = null;
      if (this.state.error === message) this.update({ error: null });
    }, 4000);
  }

  /** 是否已绑定。 */
  isBound(): boolean {
    return loadBinding() !== null;
  }

  /** 凭扫码取得的绑定码完成绑定。 */
  async bind(pairingCode: string, clientName: string): Promise<{ ok: boolean; error?: string }> {
    if (this.cloud) {
      // 收到新一轮核对码时移除上一轮撤销提示，仍需等待电脑确认才能连接。
      const result = await pairCloud(this.serverBase, pairingCode, clientName, message => {
        this.update({ error: message, revoked: false });
      });
      if (result.ok) { this.update({ error: null, revoked: false }); this.connect(); }
      else if (!this.state.revoked) this.update({ error: null });
      return result;
    }
    return new Promise((resolve) => {
      const ws = this.openSocket();
      let settled = false;

      const finish = (result: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const timeout = window.setTimeout(() => {
        finish({ ok: false, error: '连接超时，请检查网络后重试' });
        ws.close();
      }, 10_000);

      const sendBind = () => {
        ws.send(
          JSON.stringify({
            type: 'mobile.bind',
            protocolVersion: PROTOCOL_VERSION,
            pairingCode,
            clientName,
          }),
        );
      };

      // 预建连接可能已打开：立即发送，不等 onopen
      if (ws.readyState === WebSocket.OPEN) sendBind();
      else ws.onopen = sendBind;

      ws.onmessage = (event) => {
        const msg = this.parse(event.data);
        if (!msg) return;

        if (msg.type === 'bind.success') {
          saveBinding(msg.bindingToken, msg.deviceName);
          // 请服务端写一份 Cookie 备份：iOS 主屏幕独立窗口的 localStorage
          // 被系统回收后，靠它恢复凭证而不是掉回绑定页。失败不阻塞绑定。
          void persistBindingCookie(this.serverBase, msg.bindingToken);
          window.clearTimeout(timeout);
          this.update({ deviceName: msg.deviceName, revoked: false, error: null });
          // 绑定成功后复用当前连接进入正常会话
          this.installWatchers();
          this.adoptSocket(ws, undefined, true);
          finish({ ok: true });
          return;
        }

        if (msg.type === 'error') {
          window.clearTimeout(timeout);
          finish({ ok: false, error: msg.message });
          ws.close();
        }
      };

      ws.onerror = () => {
        window.clearTimeout(timeout);
        finish({ ok: false, error: '无法连接服务器' });
      };

      ws.onclose = () => {
        window.clearTimeout(timeout);
        finish({ ok: false, error: '连接已断开' });
      };
    });
  }

  /** 使用已保存的凭证建立会话。 */
  connect(): void {
    this.installWatchers();
    if (!navigator.onLine) { this.update({ link: 'offline' }); return; }

    // 防止看门狗、online 事件与退避定时器同时触发，建立多条连接
    if (this.socket) {
      if (this.socket.readyState === WebSocket.OPEN) return;

      if (this.socket.readyState === WebSocket.CONNECTING) {
        // 握手可能卡死（切网、入口不可达、系统挂起后常见），而且不会触发 close，
        // 旧实现会一直在这里提前返回，所有重连都被挡掉，只能刷新页面。
        // 超过超时时间就丢弃，继续走下面的新建流程。
        if (Date.now() - this.socketCreatedAt < CONNECT_TIMEOUT_MS) return;
        this.discardSocket();
      }
    }

    const binding = loadBinding();
    if (!binding) {
      this.update({ link: 'idle', error: null });
      return;
    }

    // 重连期间保持「正在重试」的提示，不要退回看起来像卡住的「正在连接…」
    this.update({
      link: this.state.link === 'reconnecting' ? 'reconnecting' : 'connecting',
      deviceName: binding.deviceName,
      // 新连接必须重新取得当前曲目和电脑在线状态。握手本身不能重新启用旧控件。
      deviceOnline: false,
      playback: null,
      revoked: false,
    });
    const ws = this.openSocket();
    this.adoptSocket(ws, binding.token);
  }

  /** 丢弃当前连接（不触发 onclose 的重连调度，由调用方决定下一步）。 */
  private discardSocket(): void {
    this.resetLan();
    const socket = this.socket;
    this.socket = null;
    this.socketCreatedAt = 0;
    if (!socket) return;
    try {
      socket.close();
    } catch {
      // 关闭失败不影响后续重建
    }
  }

  /** 接管一条连接进入正常会话（握手 + 事件绑定）。 */
  private adoptSocket(ws: WebSocket, token?: string, authenticated = false): void {
    this.socket = ws;
    this.socketCreatedAt = Date.now();
    const generation = ++this.socketGeneration;
    // Session-scoped identity: a newly authenticated socket declares its own epoch/device.
    this.cloudEpoch = null;
    this.playbackEpoch = null;
    this.playbackDeviceId = null;
    this.currentDeviceId = null;
    this.resetLan();
    let upgraded = authenticated;
    const bindingToken = token ?? loadBinding()?.token;

    const sendHello = () => {
      upgraded = true;
      this.lastMessageAt = Date.now();
      if (bindingToken) {
        ws.send(
          JSON.stringify({
            type: 'mobile.hello',
            protocolVersion: PROTOCOL_VERSION,
            bindingToken,
          }),
        );
      }
    };

    // 预建连接可能在接管前就已打开：onopen 不会再触发，必须立即补发握手
    if (!authenticated) {
      if (ws.readyState === WebSocket.OPEN) sendHello();
      else ws.onopen = sendHello;
    } else {
      // mobile.bind 已完成握手，重复 hello 会被服务端当作重复鉴权。
      ws.onopen = null;
      this.lastMessageAt = Date.now();
    }

    ws.onmessage = (event) => {
      if (this.destroyed || this.socket !== ws || this.socketGeneration !== generation ||
          this.state.revoked) return;
      this.lastMessageAt = Date.now();
      this.messageCount++;
      let epoch: number | null | undefined;
      if (this.cloud && typeof event.data === 'string') {
        try {
          const raw = JSON.parse(event.data);
          if (raw.type === 'cloud.pong') return;
          if (typeof raw.type === 'string' && raw.type.startsWith('lan.')) {
            if (raw.type === 'lan.available') {
              this.acceptLanAvailable(raw);
              return;
            }
            if (!this.lan) return;
            this.lan.handle(raw);
            return;
          }
          if (raw.type === 'hello.ack') {
            if (typeof raw.epoch === 'number' && Number.isSafeInteger(raw.epoch) && raw.epoch >= 1) {
              this.applyConnectionEpoch(raw.epoch);
            }
          } else if (raw.type === 'presence.update' && typeof raw.deviceId === 'string') {
            this.applyDevice(raw.deviceId);
          } else if (raw.type === 'state.update') {
            if (!this.acceptCloudStateEpoch(raw)) return;
            epoch = this.cloudEpoch;
          }
        } catch { return; }
      }
      const msg = this.parse(event.data);
      if (msg) this.handleMessage(msg, epoch);
    };

    ws.onerror = () => {
      if (this.destroyed || this.socket !== ws || this.state.revoked) return;
      // 网络抖动很常见，不弹错误；交给 onclose 走重连流程
      this.update({ link: 'reconnecting' });
    };

    ws.onclose = () => {
      if (this.destroyed) return;
      if (this.socket !== ws) return;
      this.socket = null;
      // 收到撤销通知后不再重连
      if (this.state.revoked) return;
      // 主动解绑后本地已无凭证，回到引导页而不是反复重连
      if (!this.isBound()) {
        this.update({ link: 'idle' });
        return;
      }
      this.update({ link: 'reconnecting' });
      this.scheduleReconnect();
      if (this.cloud && !upgraded && navigator.onLine) void this.checkRejectedUpgrade(generation);
    };
  }

  // 浏览器不向 WebSocket 暴露握手失败的 HTTP 状态。断网时可能错过撤销通知，
  // 因此并行核对会话；网络故障仍走原有退避，不等待这个请求才重连。
  private async checkRejectedUpgrade(generation: number): Promise<void> {
    try {
      await cloudRequest(this.serverBase, '/api/session');
    } catch (error: unknown) {
      if (!(error instanceof Error) || !('status' in error) || error.status !== 401 ||
          !('code' in error) || error.code !== 'INVALID_TOKEN') return;
      // 旧请求的迟到响应不能清除用户已恢复或重新绑定的会话。
      if (this.destroyed || this.socketGeneration !== generation || this.state.link !== 'reconnecting' ||
          this.state.revoked || !this.isBound()) return;
      this.authorizationLost('授权已失效，请重新扫码绑定');
    }
  }

  private authorizationLost(reason: string): void {
    if (this.errorTimer !== null) window.clearTimeout(this.errorTimer);
    this.errorTimer = null;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.cloudHeartbeat !== null) window.clearInterval(this.cloudHeartbeat);
    this.cloudHeartbeat = null;
    this.resetLan();
    const ws = this.socket;
    this.socket = null;
    this.socketCreatedAt = 0;
    try { ws?.close(); } catch { /* socket already gone */ }
    clearBinding();
    this.clearPending();
    this.update({ revoked: true, link: 'idle', playback: null, deviceOnline: false, error: reason });
  }

  private handleMessage(msg: ServerMessage, epoch?: number | null): void {
    switch (msg.type) {
      case 'hello.ack':
        this.reconnectAttempt = 0;
        if (this.cloud) {
          this.cloudClockOffset = msg.serverTime - Date.now();
          if (this.cloudHeartbeat !== null) window.clearInterval(this.cloudHeartbeat);
          const pulse = () => {
            this.send({ type: 'cloud.ping' });
            this.send({ type: 'cloud.presence', visible: !document.hidden });
          };
          pulse();
          this.cloudHeartbeat = window.setInterval(pulse, 25_000);
        }
        // 老版本已绑定的手机也补齐个人入口及服务端 Cookie 备份。
        const binding = loadBinding();
        if (binding && !this.cloud) {
          saveBinding(binding.token, binding.deviceName);
          void persistBindingCookie(this.serverBase, binding.token);
        }
        this.update({ link: 'online', error: null });
        return;

      case 'state.update': {
        if (this.cloud) {
          const incomingEpoch = epoch ?? this.cloudEpoch;
          // Compare sequence numbers only within the same connection epoch and device.
          if (this.state.playback && this.playbackEpoch !== null &&
              incomingEpoch !== null && incomingEpoch !== this.playbackEpoch) return;
          if (this.currentDeviceId !== null && this.playbackDeviceId !== null &&
              this.currentDeviceId !== this.playbackDeviceId) return;
          // A slower cloud copy must not overwrite a newer LAN or cloud snapshot.
          if (this.state.playback && msg.state.seq < this.state.playback.seq) return;
          this.playbackEpoch = incomingEpoch;
          this.playbackDeviceId = this.currentDeviceId;
        }
        const pending = this.state.pending;
        this.update({ playback: msg.state, link: 'online' });
        if (isQueuePlayback(pending?.name) && !this.state.pending) {
          this.setError('播放队列已变化，点歌结果未确认');
        }
        this.clearPendingIfConfirmed();
        return;
      }

      case 'presence.update':
        this.update({ deviceOnline: msg.online, ...(this.cloud && !msg.online ? { playback: null } : {}) });
        return;

      case 'command.dispatched':
        // 指令已送达桌面端，界面继续等待真实状态确认
        return;

      case 'command.result': {
        const { result } = msg;
        this.diag?.result(result.commandId, result.ok);
        const request = this.queueRequest;
        if (request?.commandId === result.commandId) {
          this.clearQueueRequest();
          const page = result.queue;
          if (result.ok && page && page.token === request.token && page.offset === request.offset &&
              queuePageMatchesState(page, this.state.playback?.queue)) {
            this.update({ queueLoading: false, queueError: null, queuePage: page });
          } else {
            this.update({ queueLoading: false, queueError: result.error ?? '队列读取失败，请重试' });
          }
          return;
        }
        // 超时、重试、断线或队列更新后，旧请求的结果不能影响新请求。
        const pending = this.state.pending;
        if (pending?.commandId !== result.commandId) return;
        if (!result.ok || result.queue) {
          this.clearPending('failed');
          this.setError(result.error ?? '操作失败');
          return;
        }
        if (pending.name === 'seek' || isQueuePlayback(pending.name)) {
          const confirmed = pending.name === 'seek' ? { seekConfirmed: true } : { queueConfirmed: true };
          this.update({ pending: { ...pending, ...confirmed } });
          this.clearPendingIfConfirmed();
        }
        if (pending.name === 'setSleepTimer' && pending.minutes !== undefined) saveTimerMinutes(pending.minutes);
        if (['setSleepTimer', 'extendSleepTimer', 'cancelSleepTimer'].includes(pending.name)) this.clearPending('confirmed-result');
        return;
      }

      case 'revoked':
        this.authorizationLost(msg.reason);
        return;

      case 'ping':
        this.send({ type: 'pong', ts: msg.ts });
        return;

      case 'error':
        if (msg.fatal) {
          // 致命错误：凭证失效，清除并回到绑定引导
          this.authorizationLost(msg.message);
          return;
        }
        // 中继拒绝指令时可能没有 commandId。并发时不能误取消另一条请求。
        if (this.queueRequest && !this.state.pending) {
          this.clearQueueRequest();
          this.update({ queueLoading: false, queueError: msg.message });
          return;
        }
        if (!this.queueRequest && isQueuePlayback(this.state.pending?.name)) this.clearPending('failed');
        this.setError(msg.message);
        return;
    }
  }

  private clearQueueRequest(): void {
    if (this.queueRequest) window.clearTimeout(this.queueRequest.timer);
    this.queueRequest = null;
  }

  /** 可丢弃的位置提示。没有指令回执、重试或乐观状态，不占用真实点歌的通道。 */
  previewQueue(queueToken: string, index: number | null): void {
    if (this.state.link !== 'online' || !this.state.deviceOnline || this.state.revoked) return;
    const queue = this.state.playback?.queue;
    if (index !== null && (this.state.pending || !queue?.canPlay || !queue.canPreview ||
        queue.token !== queueToken || !Number.isInteger(index) || index < 0 || index >= queue.total)) return;
    this.send({ type: 'mobile.queue.preview', queueToken, index,
      issuedAt: Date.now() + (this.cloud ? this.cloudClockOffset : 0) });
  }

  /** 按需读取一页。快速跳页时只接收最新一页的结果。 */
  getQueue(queueToken: string, queueOffset: number): void {
    const queue = this.state.playback?.queue;
    if (this.state.link !== 'online' || !this.state.deviceOnline || !queue || queue.token !== queueToken ||
        !Number.isInteger(queueOffset) || queueOffset < 0 || queueOffset >= queue.total ||
        queueOffset % QUEUE_PAGE_SIZE !== 0 || this.queueRequest?.offset === queueOffset) return;

    this.clearQueueRequest();
    const commandId = newCommandId();
    const command: Command = {
      commandId, name: 'getQueue', queueToken, queueOffset,
      issuedAt: Date.now() + (this.cloud ? this.cloudClockOffset : 0),
    };
    if (!this.send({ type: 'mobile.command', command })) {
      this.update({ queueLoading: false, queueError: '连接已断开，正在重连…' });
      this.reconnectNow();
      return;
    }

    const timer = window.setTimeout(() => {
      if (this.queueRequest?.commandId !== commandId) return;
      this.clearQueueRequest();
      this.update({ queueLoading: false, queueError: '读取队列超时，请重试' });
    }, QUEUE_LOAD_TIMEOUT_MS);
    this.queueRequest = { commandId, token: queueToken, offset: queueOffset, timer };
    this.update({ queueLoading: true, queueError: null });
  }

  playQueueItem(queueToken: string, queueItemId: string): void {
    this.sendCommand('playQueueItem', { queueToken, queueItemId });
  }

  insertQueueItem(queueToken: string, queueItemId: string): void {
    this.sendCommand('insertQueueItem', { queueToken, queueItemId });
  }

  /**
   * 下发控制指令。
   * 界面进入等待态，不修改任何播放数据；收到真实状态后才更新。
   */
  sendCommand(
    name: CommandName,
    params?: Omit<Command, 'name' | 'commandId' | 'issuedAt'>,
  ): void {
    if (this.state.link !== 'online') {
      this.setError('当前未连接，无法操作');
      return;
    }

    if (name === 'getQueue') {
      if (params?.queueToken && params.queueOffset !== undefined) this.getQueue(params.queueToken, params.queueOffset);
      return;
    }
    if (isQueuePlayback(this.state.pending?.name)) {
      this.setError('正在确认点歌，请稍候');
      return;
    }
    if (isQueuePlayback(name)) {
      const queue = this.state.playback?.queue;
      if (!this.state.deviceOnline || !queue || queue.token !== params?.queueToken ||
          typeof params.queueItemId !== 'string' || !/^[1-9][0-9]{0,18}$/.test(params.queueItemId)) {
        this.setError('播放队列已变化，请重新选择');
        return;
      }
      if (queue.currentId === params.queueItemId) return;
      if (!queue.canPlay) {
        this.setError('当前队列仅可查看，暂时无法点歌');
        return;
      }
      if (name === 'insertQueueItem' && queue.canInsert !== true) {
        this.setError('当前电脑暂不支持插播');
        return;
      }
      if (this.state.pending) {
        this.setError('上次操作尚未完成，请稍候');
        return;
      }
    }

    if (name === 'seek') {
      const playback = this.state.playback;
      if (!this.state.deviceOnline || !playback?.capabilities.seek || !playback.seekToken ||
          params?.seekToken !== playback.seekToken || params.position == null || !Number.isInteger(params.position) ||
          params.position < 0 || params.position > 86400 || playback.duration == null || params.position >= playback.duration ||
          this.state.pending?.name === 'seek') return;
    }

    // 允许连续操作：新指令覆盖上一个等待态。
    // 旧实现直接 return，快速连点会表现为“按钮失灵”。
    if (this.state.pending) this.clearPending('superseded');

    const volume = params?.volume;
    const minutes = params?.minutes;

    const command: Command = {
      commandId: newCommandId(),
      name,
      issuedAt: Date.now() + (this.cloud ? this.cloudClockOffset : 0),
    };
    if (isQueuePlayback(name)) {
      command.queueToken = params!.queueToken;
      command.queueItemId = params!.queueItemId;
    }
    if (name === 'seek') {
      command.position = params!.position;
      command.seekToken = params!.seekToken;
    }
    if (volume !== undefined) command.volume = volume;
    if (minutes !== undefined) command.minutes = minutes;
    if (params?.repeatMode !== undefined) command.repeatMode = params.repeatMode;
    if (params?.shuffleEnabled !== undefined) command.shuffleEnabled = params.shuffleEnabled;

    const direct = this.cloud && this.socket?.readyState === WebSocket.OPEN && this.cloudEpoch !== null &&
      this.state.link === 'online' && this.state.deviceOnline && this.lan?.tryCommand(command);
    const sent = direct || this.send({ type: 'mobile.command', command });
    if (!sent) {
      this.setError('连接已断开，正在重连…');
      this.reconnectNow();
      return;
    }
    this.diag?.sent(command.commandId, name, direct ? 'lan' : 'cloud');

    this.setError(null);
    this.update({
      pending: {
        commandId: command.commandId,
        name,
        startedAt: Date.now(),
        baselineSeq: this.state.playback?.seq,
        ...(name === 'seek' ? { position: command.position, seekToken: command.seekToken } : {}),
        ...(isQueuePlayback(name) ? {
          queueToken: command.queueToken,
          queueTotal: this.state.playback?.queue?.total,
          ...(name === 'insertQueueItem' ? { queueOriginId: this.state.playback?.queue?.currentId } : {}),
          queueItemId: command.queueItemId,
        } : {}),
        baselineTrack: this.state.playback?.track,
        baselineMuted: this.state.playback?.muted,
        baselineStatus: this.state.playback?.status,
        ...(volume !== undefined ? { volume } : {}),
        ...(minutes !== undefined ? { minutes } : {}),
        ...(command.repeatMode !== undefined ? { repeatMode: command.repeatMode } : {}),
        ...(command.shuffleEnabled !== undefined ? { shuffleEnabled: command.shuffleEnabled } : {}),
      },
    });

    // 超时未确认则恢复按钮，提示未确认
    const timeout = isQueuePlayback(name) ? QUEUE_PLAY_TIMEOUT_MS :
      this.cloud || name === 'seek' || name === 'setRepeatMode' || name === 'setShuffle' ? 5000 : COMMAND_CONFIRM_TIMEOUT_MS;
    this.pendingTimer = window.setTimeout(() => {
      if (this.state.pending?.commandId === command.commandId) {
        this.clearPending('timeout');
        this.setError(isQueuePlayback(name) ? '电脑尚未确认点歌，请查看当前播放状态' :
          this.cloud ? '执行结果尚未确认，请查看当前状态' : '操作未确认，请重试');
      }
    }, timeout);
  }

  /** 收到真实状态后清除等待态。 */
  private clearPendingIfConfirmed(): void {
    if (!this.state.pending) return;
    const { pending, playback } = this.state;
    // A background snapshot is not confirmation that this timer command was accepted.
    if (['setSleepTimer', 'extendSleepTimer', 'cancelSleepTimer'].includes(pending.name)) return;
    if (pending.baselineSeq !== undefined && playback && playback.seq <= pending.baselineSeq) return;
    // 只有插播可能换版。点歌与插播都需要真实目标播放快照和本次成功回执，两者顺序不限。
    if (isQueuePlayback(pending.name) && (!pending.queueConfirmed || playback?.status !== 'playing' ||
        playback.player?.id !== 'cloudmusic' || !playback.queue ||
        playback.queue.token !== (pending.queueNextToken ?? pending.queueToken) ||
        playback.queue.currentId !== pending.queueItemId)) return;
    if (pending.name === 'seek') {
      // 结果和状态可能乱序到达。只有同一首歌的桌面读回和执行成功均到达才确认。
      if (playback?.seekToken && playback.seekToken !== pending.seekToken) {
        this.clearPending();
        return;
      }
      if (!pending.seekConfirmed || playback?.seekToken !== pending.seekToken ||
          playback?.position == null || pending.position == null ||
          Math.abs(playback.position - pending.position) > 2) return;
    }
    // 周期性进度快照也会增加 seq，不能把它当成播放、暂停或调音确认。
    if (pending.name === 'toggleMute' && playback?.muted === pending.baselineMuted) return;
    if (pending.name === 'playPause' && playback?.status === pending.baselineStatus) return;
    if ((pending.name === 'previous' || pending.name === 'next') &&
        playback?.track?.title === pending.baselineTrack?.title &&
        playback?.track?.artist === pending.baselineTrack?.artist &&
        playback?.track?.album === pending.baselineTrack?.album) return;
    if (pending.name === 'play' && playback?.status !== 'playing') return;
    if (pending.name === 'pause' && playback?.status !== 'paused') return;
    if (pending.name === 'setVolume' && playback?.volume !== pending.volume) return;
    // 应用音频会话短暂消失时留住本次等待，仍可接收失败回执或之后的应用音量读数。
    if (pending.name === 'setPlayerVolume' && (playback?.playerVolume == null ||
        playback.playerVolume !== pending.volume)) return;
    if (pending.name === 'setRepeatMode' && (playback?.repeatMode !== pending.repeatMode ||
        (playback?.capabilities.exclusivePlayMode && playback.shuffleEnabled))) return;
    if (pending.name === 'setShuffle' && playback?.shuffleEnabled !== pending.shuffleEnabled) return;
    this.clearPending('confirmed-state');
  }

  private clearPending(reason: ClearReason = 'cancelled'): void {
    if (this.pendingTimer !== null) {
      window.clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.state.pending) {
      this.diag?.cleared(this.state.pending.commandId, reason);
      this.update({ pending: null });
    }
  }

  /** 主动解绑。区别于被电脑端撤销：这里应回到首次引导，而不是「授权已失效」。 */
  unbind(): void {
    if (this.cloud) { void this.unbindCloud(); return; }
    this.send({ type: 'mobile.unbind' });
    clearBinding();
    this.update({ link: 'idle', playback: null, deviceOnline: false, revoked: false, error: null });
    this.socket?.close();
    this.socket = null;
  }

  private async unbindCloud(): Promise<void> {
    this.resetLan();
    try {
      await cloudRequest(this.serverBase, '/api/session', { method: 'DELETE' });
      clearBinding(); this.clearPending();
      const ws = this.socket; this.socket = null;
      if (ws) { ws.onmessage = null; ws.onclose = null; ws.close(); }
      this.update({ link: 'idle', playback: null, deviceOnline: false, revoked: false, error: null });
    } catch { this.setError('解绑尚未确认，请连接后重试'); }
  }

  private send(payload: unknown): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(payload));
    return true;
  }

  private openSocket(): WebSocket {
    const early = this.takeEarlySocket();
    if (early) return early;

    const url = this.serverBase.replace(/^http/, 'ws') + '/ws';
    return new WebSocket(url, WS_SUBPROTOCOL);
  }

  /**
   * 取走入口 HTML 预建的连接（见 index.html 的内联脚本）。
   *
   * 预连与页面加载并行，省掉「等主 bundle 就绪才开始握手」的时间。
   * 只在连接仍可用（握手中或已打开）时返回；已关闭或出错则丢弃，按正常流程新建。
   */
  private takeEarlySocket(): WebSocket | null {
    const w = window as unknown as { __nmrcEarlySocket?: WebSocket; __nmrcEarlySocketAt?: number };
    const early = w.__nmrcEarlySocket;
    if (!early) return null;
    delete w.__nmrcEarlySocket;

    if (early.readyState === WebSocket.OPEN) return early;

    if (early.readyState === WebSocket.CONNECTING) {
      // 入口脚本可能在页面加载很久之前就建了连接；太久没连上就别再等它
      const createdAt = w.__nmrcEarlySocketAt ?? Date.now();
      if (Date.now() - createdAt <= CONNECT_TIMEOUT_MS) return early;
      try {
        early.close();
      } catch {
        // 忽略
      }
      return null;
    }
    return null;
  }

  private scheduleReconnect(): void {
    if (this.destroyed) return;
    if (this.reconnectTimer !== null) return;

    const delay = Math.min(1000 * 2 ** this.reconnectAttempt, MAX_RECONNECT_DELAY_MS);
    this.reconnectAttempt++;

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.destroyed) this.connect();
    }, delay);
  }

  /** 立即重连：跳过退避。用于网络恢复、页面回到前台、发送失败。 */
  private reconnectNow(): void {
    if (this.destroyed || this.state.revoked) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
    this.connect();
  }

  /**
   * 安装网络 / 可见性监听与看门狗。
   *
   * 手机切飞行模式再恢复时，WebSocket 往往不会立刻触发 close：
   * 只靠 onclose 重连会让界面长时间停在「正在重连…」，用户只能刷新页面。
   * 这里补三条兜底：系统 online 事件、页面回到前台、每 5 秒巡检。
   */
  private installWatchers(): void {
    if (this.watchersInstalled) return;
    this.watchersInstalled = true;

    const silent = () => this.lastMessageAt > 0 && Date.now() - this.lastMessageAt > DEAD_SOCKET_MS;
    const kick = () => {
      if (this.destroyed || this.state.revoked || !this.isBound()) return;
      if (this.socket?.readyState === WebSocket.OPEN) {
        if (!silent()) return;
        // 长时间锁屏后系统可能已断网，但浏览器还没派发 close。不要等旧连接关闭。
        this.discardSocket();
        this.update({ link: 'reconnecting' });
      }
      this.reconnectNow();
    };

    // 换网或回到前台时旧套接字可能仍显示 OPEN 但实际已失效：云端立即探测（无响应就重建），
    // 本地模式沿用原判断；否则要等 TCP 超时或 45 秒静默，期间界面停在“已连接”却发不出指令。
    const wake = () => {
      if (this.destroyed || this.state.revoked || !this.isBound()) return;
      if (this.socket?.readyState === WebSocket.OPEN && this.state.link === 'online') {
        if (silent()) {
          kick();
          return;
        }
        if (this.cloud) {
          this.probeSocket();
          this.rearmLan();
        }
        return;
      }
      this.reconnectNow();
    };

    window.addEventListener('online', wake);
    window.addEventListener('pageshow', event => { if (event.persisted) wake(); });
    window.addEventListener('offline', () => {
      if (this.destroyed || !this.isBound() || this.state.revoked) return;
      this.socket?.close();
      this.update({ link: 'offline' });
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) wake();
      else this.resetLan();
      if (this.cloud && this.state.link === 'online' && this.socket?.readyState === WebSocket.OPEN) {
        this.send({ type: 'cloud.ping' });
        this.send({ type: 'cloud.presence', visible: !document.hidden });
        if (!document.hidden) this.send({ type: 'mobile.state.request' });
      }
    });

    this.watchdogTimer = window.setInterval(() => {
      if (this.destroyed || this.state.revoked || !this.isBound()) return;

      this.refreshTransport();
      // 半开连接：仍显示在线，但长时间收不到任何消息（连心跳也停了）
      if (this.socket?.readyState === WebSocket.OPEN) {
        if (silent()) kick();
        return;
      }

      // 握手卡死：不会触发 close，必须主动丢弃并重建
      if (this.socket?.readyState === WebSocket.CONNECTING) {
        if (Date.now() - this.socketCreatedAt > CONNECT_TIMEOUT_MS) {
          this.discardSocket();
          this.update({ link: 'reconnecting' });
          this.scheduleReconnect();
        }
        return;
      }

      if (this.state.link !== 'online' && this.reconnectTimer === null) {
        this.reconnectNow();
      }
    }, WATCHDOG_INTERVAL_MS);
  }

  private parse(data: unknown): ServerMessage | null {
    if (typeof data !== 'string') return null;
    const result = parseServerMessage(data);
    return result.ok ? result.value : null;
  }

  destroy(): void {
    this.destroyed = true;
    this.resetLan();
    this.clearQueueRequest();
    if (this.errorTimer !== null) window.clearTimeout(this.errorTimer);
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.pendingTimer !== null) window.clearTimeout(this.pendingTimer);
    if (this.watchdogTimer !== null) window.clearInterval(this.watchdogTimer);
    if (this.cloudHeartbeat !== null) window.clearInterval(this.cloudHeartbeat);
    this.socket?.close();
    this.socket = null;
  }
}
