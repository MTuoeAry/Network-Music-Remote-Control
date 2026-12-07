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
  WS_SUBPROTOCOL,
  parseServerMessage,
  type Command,
  type CommandName,
  type PlaybackState,
  type ServerMessage,
} from '@nmrc/protocol';

import { loadBinding, saveBinding, clearBinding } from './storage';

/** 连接状态。 */
export type LinkState = 'idle' | 'connecting' | 'online' | 'reconnecting' | 'offline';

/** 指令等待态。 */
export interface PendingCommand {
  commandId: string;
  name: CommandName;
  startedAt: number;
  /** setVolume 的目标值，用于等待期间保持滑块位置，避免回弹。 */
  volume?: number;
}

/** 指令确认超时（毫秒）。超时后恢复按钮可点并提示未确认。 */
const COMMAND_CONFIRM_TIMEOUT_MS = 1500;

/** 重连退避上限。 */
const MAX_RECONNECT_DELAY_MS = 30_000;

export interface RemoteState {
  /** 连接状态。 */
  link: LinkState;
  /** 设备是否在线（桌面端连接存在）。 */
  deviceOnline: boolean;
  /** 设备名称。 */
  deviceName: string | null;
  /** 最新播放状态。null 表示尚未收到。 */
  playback: PlaybackState | null;
  /** 等待确认的指令；非 null 时对应按钮显示等待态。 */
  pending: PendingCommand | null;
  /** 最近一次错误提示。 */
  error: string | null;
  /** 授权已失效，需要重新绑定。 */
  revoked: boolean;
}

type Listener = (state: RemoteState) => void;

export class RemoteClient {
  private socket: WebSocket | null = null;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private pendingTimer: number | null = null;
  private errorTimer: number | null = null;
  private destroyed = false;

  private state: RemoteState = {
    link: 'idle',
    deviceOnline: false,
    deviceName: null,
    playback: null,
    pending: null,
    error: null,
    revoked: false,
  };

  private readonly listeners = new Set<Listener>();

  constructor(private readonly serverBase: string) {}

  /** 订阅状态变化。 */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private update(patch: Partial<RemoteState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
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

      ws.onopen = () => {
        ws.send(
          JSON.stringify({
            type: 'mobile.bind',
            protocolVersion: PROTOCOL_VERSION,
            pairingCode,
            clientName,
          }),
        );
      };

      ws.onmessage = (event) => {
        const msg = this.parse(event.data);
        if (!msg) return;

        if (msg.type === 'bind.success') {
          saveBinding(msg.bindingToken, msg.deviceName);
          window.clearTimeout(timeout);
          this.update({ deviceName: msg.deviceName, revoked: false, error: null });
          // 绑定成功后复用当前连接进入正常会话
          this.adoptSocket(ws);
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
    const binding = loadBinding();
    if (!binding) {
      this.update({ link: 'idle', error: null });
      return;
    }

    this.update({ link: 'connecting', deviceName: binding.deviceName, revoked: false });
    const ws = this.openSocket();
    this.adoptSocket(ws, binding.token);
  }

  /** 接管一条连接进入正常会话（握手 + 事件绑定）。 */
  private adoptSocket(ws: WebSocket, token?: string): void {
    this.socket = ws;
    const bindingToken = token ?? loadBinding()?.token;

    ws.onopen = () => {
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

    ws.onmessage = (event) => {
      const msg = this.parse(event.data);
      if (msg) this.handleMessage(msg);
    };

    ws.onerror = () => {
      this.update({ link: 'offline', error: '连接异常' });
    };

    ws.onclose = () => {
      if (this.destroyed) return;
      this.socket = null;
      // 收到撤销通知后不再重连
      if (this.state.revoked) return;
      this.update({ link: 'reconnecting' });
      this.scheduleReconnect();
    };
  }

  private handleMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case 'hello.ack':
        this.reconnectAttempt = 0;
        this.update({ link: 'online', error: null });
        return;

      case 'state.update':
        this.update({ playback: msg.state, link: 'online' });
        this.clearPendingIfConfirmed();
        return;

      case 'presence.update':
        this.update({ deviceOnline: msg.online });
        return;

      case 'command.dispatched':
        // 指令已送达桌面端，界面继续等待真实状态确认
        return;

      case 'command.result':
        if (!msg.result.ok) {
          this.clearPending();
          this.setError(msg.result.error ?? '操作失败');
        }
        return;

      case 'revoked':
        clearBinding();
        this.clearPending();
        this.update({
          revoked: true,
          link: 'idle',
          playback: null,
          deviceOnline: false,
          error: msg.reason,
        });
        return;

      case 'ping':
        this.send({ type: 'pong', ts: msg.ts });
        return;

      case 'error':
        if (msg.fatal) {
          // 致命错误：凭证失效，清除并回到绑定引导
          clearBinding();
          this.update({ revoked: true, link: 'idle', error: msg.message });
          return;
        }
        this.setError(msg.message);
        return;
    }
  }

  /**
   * 下发控制指令。
   * 界面进入等待态，不修改任何播放数据；收到真实状态后才更新。
   */
  sendCommand(name: CommandName, volume?: number): void {
    if (this.state.link !== 'online') {
      this.setError('当前未连接，无法操作');
      return;
    }

    // 允许连续操作：新指令覆盖上一个等待态。
    // 旧实现直接 return，快速连点会表现为“按钮失灵”。
    if (this.state.pending) this.clearPending();

    const command: Command = {
      commandId: crypto.randomUUID(),
      name,
      issuedAt: Date.now(),
    };
    if (volume !== undefined) command.volume = volume;

    const sent = this.send({ type: 'mobile.command', command });
    if (!sent) {
      this.setError('发送失败，请重试');
      return;
    }

    this.update({
      pending: {
        commandId: command.commandId,
        name,
        startedAt: Date.now(),
        ...(volume !== undefined ? { volume } : {}),
      },
    });

    // 超时未确认则恢复按钮，提示未确认
    this.pendingTimer = window.setTimeout(() => {
      if (this.state.pending?.commandId === command.commandId) {
        this.update({ pending: null });
        this.setError('操作未确认，请重试');
      }
    }, COMMAND_CONFIRM_TIMEOUT_MS);
  }

  /** 收到真实状态后清除等待态。 */
  private clearPendingIfConfirmed(): void {
    if (!this.state.pending) return;
    this.clearPending();
  }

  private clearPending(): void {
    if (this.pendingTimer !== null) {
      window.clearTimeout(this.pendingTimer);
      this.pendingTimer = null;
    }
    if (this.state.pending) this.update({ pending: null });
  }

  /** 主动解绑。区别于被电脑端撤销：这里应回到首次引导，而不是「授权已失效」。 */
  unbind(): void {
    this.send({ type: 'mobile.unbind' });
    clearBinding();
    this.update({ link: 'idle', playback: null, deviceOnline: false, revoked: false, error: null });
    this.socket?.close();
    this.socket = null;
  }

  private send(payload: unknown): boolean {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(payload));
    return true;
  }

  private openSocket(): WebSocket {
    const url = this.serverBase.replace(/^http/, 'ws') + '/ws';
    return new WebSocket(url, WS_SUBPROTOCOL);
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

  private parse(data: unknown): ServerMessage | null {
    if (typeof data !== 'string') return null;
    const result = parseServerMessage(data);
    return result.ok ? result.value : null;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.pendingTimer !== null) window.clearTimeout(this.pendingTimer);
    this.socket?.close();
    this.socket = null;
  }
}
