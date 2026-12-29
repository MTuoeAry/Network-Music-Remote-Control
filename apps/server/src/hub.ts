/**
 * 连接中枢：管理 WebSocket 连接、鉴权、指令转发与状态同步。
 *
 * 安全要点：
 * - 未完成鉴权的连接不得下发任何指令，也不得接收状态。
 * - 每个连接绑定唯一身份（设备或绑定关系），跨设备指令一律拒绝。
 * - 解绑后立即拒绝该终端的新指令，包括来自解绑前已建立连接的指令。
 * - 指令时间戳过旧即拒绝（防重放），并对每个绑定做频率限制。
 */

import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';

import {
  COMMAND_MAX_AGE_MS,
  HEARTBEAT_INTERVAL_MS,
  PAIRING_TTL_MS,
  WS_SUBPROTOCOL,
  parseClientMessage,
  queuePageMatchesState,
  allowQueuePreview,
  type MobileQueuePreview,
  queueRequestError,
  type BindingInfo,
  type ClientMessage,
  type Command,
  type CommandResult,
  type ErrorCode,
  type PlaybackState,
  type ServerMessage,
} from '@nmrc/protocol';

import {
  generateId,
  generatePairingCode,
  generateToken,
  hashToken,
  safeEqualHex,
} from './security/tokens.js';
import type { Store } from './store.js';

/** 连接身份。 */
type Identity =
  | { kind: 'desktop'; deviceId: string }
  | { kind: 'mobile'; deviceId: string; bindingId: string };

/** 单条指令的分段耗时跟踪（全部使用服务端本地时钟）。 */
interface CommandTrace {
  commandId: string;
  desktop: Connection;
  page?: { token: string; offset: number };
  bindingId: string;
  deviceId: string;
  /** 服务端收到指令的时间。 */
  recvAt: number;
  relayMs: number;
  resultMs?: number;
  /** 收到首个「内容确实变化」的状态时间。 */
  stateAt?: number;
  /** 桌面端上报的耗时。 */
  execMs?: number;
  changeMs?: number | null;
  timer: NodeJS.Timeout;
}

interface Connection {
  preview?: { owner: Connection; token: string };
  previewAt?: number;
  visible?: boolean;
  /** Only populated by the same-origin rollback bridge, never from a URL. */
  mobileCookieToken?: string;
  ws: WebSocket;
  /** 未鉴权时为 null。 */
  identity: Identity | null;
  /** 最近一次收到任意消息的时间，用于心跳超时判定。 */
  lastMessageAt: number;
  /** 最近一次心跳未响应的时间。 */
  awaitingPongSince: number | null;
}

export interface HubOptions {
  store: Store;
  /** 扫码后打开的移动端基础 URL，用于拼装绑定链接。 */
  publicBaseUrl: string;
  /** 时钟函数，测试时可注入。 */
  now?: () => number;
  /** 单个绑定每秒允许的指令数。 */
  commandsPerSecond?: number;
}

/** 频率限制窗口内允许的突发量。 */
const RATE_BURST = 20;

export class Hub {
  private readonly store: Store;
  private readonly publicBaseUrl: string;
  private readonly now: () => number;
  private readonly ratePerSecond: number;

  private readonly connections = new Set<Connection>();
  /** deviceId → 桌面端连接。同一设备仅保留最新一条连接。 */
  private readonly desktops = new Map<string, Connection>();
  /** bindingId → 同一移动授权的全部窗口连接。 */
  private readonly mobiles = new Map<string, Set<Connection>>();
  /** deviceId → 最近一次上报的播放状态。 */
  private readonly states = new Map<string, PlaybackState>();
  /** bindingId → 令牌桶剩余额度与上次补充时间。 */
  private readonly rateBuckets = new Map<string, { tokens: number; updatedAt: number }>();
  /** 与桌面端去重范围一致，防止同一设备不同绑定复用 ID 抢收回执。 */
  private readonly seenCommands = new Map<string, number>();

  /** 按设备和指令 ID 关联发起绑定、桌面连接与分段耗时。 */
  private readonly commandTraces = new Map<string, CommandTrace>();

  private heartbeatTimer: NodeJS.Timeout | null = null;

  constructor(options: HubOptions) {
    this.store = options.store;
    this.publicBaseUrl = options.publicBaseUrl.replace(/\/+$/, '');
    this.now = options.now ?? (() => Date.now());
    this.ratePerSecond = options.commandsPerSecond ?? 10;
    this.startHeartbeat();
  }

  // -------------------------------------------------------------------------
  // 连接生命周期
  // -------------------------------------------------------------------------

  /** 接管一条新连接。 */
  attach(ws: WebSocket, mobileCookieToken?: string): void {
    const conn: Connection = {
      ws,
      identity: null,
      lastMessageAt: this.now(),
      awaitingPongSince: null,
      mobileCookieToken,
    };
    this.connections.add(conn);

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        this.sendError(conn, 'INVALID_COMMAND', '不支持二进制消息', false);
        return;
      }
      conn.lastMessageAt = this.now();
      this.handleMessage(conn, data.toString());
    });

    ws.on('close', () => this.detach(conn));
    ws.on('error', () => this.detach(conn));
  }

  private detach(conn: Connection): void {
    if (!this.connections.delete(conn)) return;
    this.cleanupIdentity(conn);
  }

  /** 连接断开时清理其身份映射并通知在线状态变化。 */
  private cleanupIdentity(conn: Connection): void {
    const identity = conn.identity;
    if (!identity) return;

    if (identity.kind === 'desktop') {
      if (this.desktops.get(identity.deviceId) === conn) {
        this.desktops.delete(identity.deviceId);
        this.broadcastPresence(identity.deviceId, false);
      }
      return;
    }

    this.releasePreview(conn);
    const sessions = this.mobiles.get(identity.bindingId);
    sessions?.delete(conn);
    if (sessions?.size === 0) this.mobiles.delete(identity.bindingId);
  }

  // -------------------------------------------------------------------------
  // 消息分发
  // -------------------------------------------------------------------------

  private handleMessage(conn: Connection, text: string): void {
    if(conn.mobileCookieToken && conn.identity?.kind==='mobile') {
      let compat: { type?: string; visible?: boolean };
      try { compat=JSON.parse(text); } catch { compat={}; }
      if(compat && ['cloud.ping','cloud.presence'].includes(compat.type??'')) {
        if(!this.isBindingActive(conn.identity.bindingId)){this.sendError(conn,'BINDING_REVOKED','授权已被撤销',true);return;}
        if(compat.type==='cloud.ping')conn.ws.send('{"type":"cloud.pong"}');
        else {
          conn.visible = compat.visible !== false;
          if (!conn.visible) this.releasePreview(conn);
          this.broadcastPresence(conn.identity.deviceId,this.desktops.has(conn.identity.deviceId));
        }
        return;
      }
    }
    const parsed = parseClientMessage(text);
    if (!parsed.ok) {
      this.sendError(conn, 'INVALID_COMMAND', parsed.reason, false);
      return;
    }

    const msg = parsed.value;

    if (msg.type === 'pong') {
      conn.awaitingPongSince = null;
      return;
    }

    if (msg.type === 'mobile.bind') {
      this.handleMobileBind(conn, msg);
      return;
    }

    // 握手消息可由未鉴权连接发起
    if (msg.type === 'desktop.hello') {
      if (conn.identity) {
        this.sendError(conn, 'INVALID_COMMAND', '重复握手', false);
        return;
      }
      this.handleDesktopHello(conn, msg);
      return;
    }

    if (msg.type === 'mobile.hello') {
      if (conn.identity) {
        this.sendError(conn, 'INVALID_COMMAND', '重复握手', false);
        return;
      }
      this.handleMobileHello(conn, msg);
      return;
    }

    // 其余消息一律要求已完成鉴权
    if (!conn.identity) {
      this.sendError(conn, 'NOT_AUTHENTICATED', '请先完成握手', true);
      return;
    }

    switch (msg.type) {
      case 'desktop.pair.request':
        this.handlePairRequest(conn);
        return;
      case 'desktop.state':
        this.handleStateReport(conn, msg.state);
        return;
      case 'desktop.command.result':
        this.handleCommandResult(conn, msg.result);
        return;
      case 'desktop.command.timing':
        this.handleCommandTiming(conn, msg);
        return;
      case 'desktop.revoke':
        this.handleDesktopRevoke(conn, msg.bindingId);
        return;
      case 'desktop.bindings.list':
        this.handleBindingsList(conn);
        return;
      case 'desktop.cover':
        this.handleCoverUpload(conn, msg);
        return;
      case 'mobile.queue.preview':
        this.handleQueuePreview(conn, msg);
        return;
      case 'mobile.command':
        this.handleMobileCommand(conn, msg.command);
        return;
      case 'mobile.unbind':
        this.handleMobileUnbind(conn);
        return;
      case 'mobile.state.request':
        this.handleStateRequest(conn);
        return;
    }
  }

  // -------------------------------------------------------------------------
  // 桌面端
  // -------------------------------------------------------------------------

  private handleDesktopHello(conn: Connection, msg: Extract<ClientMessage, { type: 'desktop.hello' }>): void {
    const storedHash = this.store.getDeviceTokenHash(msg.deviceId);
    if (!storedHash) {
      this.sendError(conn, 'INVALID_TOKEN', '设备未注册', true);
      return;
    }
    if (!safeEqualHex(storedHash, hashToken(msg.deviceToken))) {
      this.sendError(conn, 'INVALID_TOKEN', '设备凭证无效', true);
      return;
    }

    this.store.updateDeviceName(msg.deviceId, msg.deviceName);
    this.store.touchDevice(msg.deviceId, this.now());

    // 同一设备的旧连接被新连接顶替
    const existing = this.desktops.get(msg.deviceId);
    if (existing && existing !== conn) {
      existing.identity = null;
      this.sendError(existing, 'INVALID_TOKEN', '该设备已在别处登录', true);
      existing.ws.close(4001, 'superseded');
    }

    conn.identity = { kind: 'desktop', deviceId: msg.deviceId };
    this.desktops.set(msg.deviceId, conn);

    // 客户端重启后 seq 会从 0 重新计数，而缓存里是上一进程的高 seq。
    // 若不清理，后续所有状态都会因「seq 更小」被当作乱序快照丢弃，
    // 移动端状态永久冻结。此处以新连接为界重置基准。
    this.states.delete(msg.deviceId);

    this.send(conn, {
      type: 'hello.ack',
      role: 'desktop',
      serverTime: this.now(),
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    });
    this.broadcastPresence(msg.deviceId, true);
  }

  private handlePairRequest(conn: Connection): void {
    const identity = conn.identity;
    if (identity?.kind !== 'desktop') {
      this.sendError(conn, 'NOT_AUTHENTICATED', '仅桌面端可申请绑定凭证', true);
      return;
    }

    const now = this.now();
    // 旧凭证立即失效，避免同一设备存在多个可用二维码
    this.store.invalidatePairingsForDevice(identity.deviceId, now);
    this.store.purgeExpiredPairings(now);

    const code = generatePairingCode();
    const expiresAt = PAIRING_TTL_MS === 0 ? 0 : now + PAIRING_TTL_MS;
    this.store.createPairing(hashToken(code), identity.deviceId, expiresAt);

    this.send(conn, {
      type: 'pair.offer',
      pairingCode: code,
      pairingUrl: `${this.publicBaseUrl}/?pair=${encodeURIComponent(code)}`,
      expiresAt,
    });
  }

  private handleStateReport(conn: Connection, state: PlaybackState): void {
    const identity = conn.identity;
    if (identity?.kind !== 'desktop') {
      this.sendError(conn, 'NOT_AUTHENTICATED', '仅桌面端可上报状态', true);
      return;
    }

    const previous = this.states.get(identity.deviceId);
    // 丢弃乱序到达的旧快照。
    // 注意：仅当 seq 更小才丢弃。桌面端在指令执行后或响应状态请求时
    // 可能上报 seq 相同但内容已变化的状态（如播放状态切换），
    // 此时必须转发，否则移动端收不到真实状态。
    if (previous && state.seq < previous.seq) return;

    // 是否「内容确实变化」：用于给指令分段计时找到第一个真实变化的状态
    const changed =
      !previous ||
      previous.status !== state.status ||
      previous.track?.title !== state.track?.title ||
      previous.volume !== state.volume ||
      previous.playerVolume !== state.playerVolume ||
      previous.playerMuted !== state.playerMuted ||
      previous.muted !== state.muted;

    if (changed) this.markCommandStateReceived(identity.deviceId);
    this.states.set(identity.deviceId, state);
    this.store.touchDevice(identity.deviceId, this.now());

    for (const mobile of this.mobileConnections()) {
      if (mobile.identity?.kind !== 'mobile') continue;
      if (mobile.identity.deviceId !== identity.deviceId) continue;
      if (!this.isBindingActive(mobile.identity.bindingId)) continue;
      this.send(mobile, { type: 'state.update', state });
    }
  }

  private handleCommandResult(conn: Connection, result: CommandResult): void {
    const identity = conn.identity;
    if (identity?.kind !== 'desktop') return;

    const key = JSON.stringify([identity.deviceId, result.commandId]);
    const trace = this.commandTraces.get(key);
    if (!trace || trace.desktop !== conn || trace.resultMs !== undefined ||
        !this.isBindingActive(trace.bindingId)) return;
    if (result.queue) {
      if (trace.page?.token !== result.queue.token || trace.page.offset !== result.queue.offset ||
          !queuePageMatchesState(result.queue, this.states.get(identity.deviceId)?.queue)) return;
    } else if (trace.page && result.ok) return;

    trace.resultMs = Math.max(0, this.now() - trace.recvAt);
    for (const mobile of this.mobiles.get(trace.bindingId) ?? [])
      this.send(mobile, { type: 'command.result', result });

    // 只读请求不会触发状态变化，不让它占用下一次实际控制的耗时统计。
    if (trace.page) {
      clearTimeout(trace.timer);
      this.commandTraces.delete(key);
    } else this.maybeEmitTiming(trace);
  }

  private handleDesktopRevoke(conn: Connection, bindingId: string): void {
    const identity = conn.identity;
    if (identity?.kind !== 'desktop') {
      this.sendError(conn, 'NOT_AUTHENTICATED', '仅桌面端可撤销授权', true);
      return;
    }

    const revoked = this.store.revokeBinding(bindingId, identity.deviceId, this.now());
    if (!revoked) {
      this.sendError(conn, 'INVALID_COMMAND', '绑定不存在或已撤销', false);
      return;
    }

    this.terminateBinding(bindingId, '授权已被电脑端撤销');
  }

  /**
   * 桌面端查询已绑定的移动端列表。
   * 仅返回该设备自身的绑定，不跨设备。
   */
  private handleBindingsList(conn: Connection): void {
    const identity = conn.identity;
    if (identity?.kind !== 'desktop') {
      this.sendError(conn, 'NOT_AUTHENTICATED', '仅桌面端可查询绑定列表', true);
      return;
    }

    this.send(conn, {
      type: 'bindings.list',
      bindings: this.listBindings(identity.deviceId),
    });
  }

  /**
   * 接收桌面端上传的封面。
   * 封面按内容寻址：同一 coverId 重复上传时直接忽略（幂等去重）。
   */
  private handleCoverUpload(
    conn: Connection,
    msg: Extract<ClientMessage, { type: 'desktop.cover' }>,
  ): void {
    const identity = conn.identity;
    if (identity?.kind !== 'desktop') {
      this.sendError(conn, 'NOT_AUTHENTICATED', '仅桌面端可上传封面', true);
      return;
    }

    // 已存在则无需重复写入
    if (this.store.hasCover(msg.coverId)) return;

    let bytes: Buffer;
    try {
      bytes = Buffer.from(msg.data, 'base64');
    } catch {
      this.sendError(conn, 'INVALID_COMMAND', '封面数据编码错误', false);
      return;
    }

    if (bytes.length === 0) {
      this.sendError(conn, 'INVALID_COMMAND', '封面数据为空', false);
      return;
    }

    this.store.putCover(msg.coverId, identity.deviceId, msg.mimeType, bytes, this.now());
  }

  // -------------------------------------------------------------------------
  // 移动端
  // -------------------------------------------------------------------------

  private handleMobileBind(conn: Connection, msg: Extract<ClientMessage, { type: 'mobile.bind' }>): void {
    if (conn.identity) {
      this.sendError(conn, 'INVALID_COMMAND', '已鉴权连接不可重新绑定', false);
      return;
    }

    const now = this.now();
    const codeHash = hashToken(msg.pairingCode);
    const pairing = this.store.getPairing(codeHash);

    if (!pairing) {
      this.sendError(conn, 'INVALID_TOKEN', '绑定凭证无效', true);
      return;
    }
    if (pairing.consumedAt !== null) {
      this.sendError(conn, 'PAIRING_CONSUMED', '绑定凭证已被使用', true);
      return;
    }
    if (pairing.expiresAt !== 0 && pairing.expiresAt <= now) {
      this.sendError(conn, 'PAIRING_EXPIRED', '绑定凭证已过期', true);
      return;
    }

    // 原子消费，确保同一凭证仅能被成功使用一次
    if (!this.store.consumePairing(codeHash, now)) {
      this.sendError(conn, 'PAIRING_CONSUMED', '绑定凭证已被使用', true);
      return;
    }

    const bindingId = generateId('bnd');
    const bindingToken = generateToken();
    this.store.createBinding(bindingId, pairing.deviceId, bindingToken, msg.clientName, now);

    conn.identity = { kind: 'mobile', deviceId: pairing.deviceId, bindingId };
    this.addMobile(bindingId, conn);
    this.store.touchBinding(bindingId, now);

    const device = this.store.getDevice(pairing.deviceId);

    this.send(conn, {
      type: 'bind.success',
      bindingToken,
      bindingId,
      deviceId: pairing.deviceId,
      deviceName: device?.name ?? '未知设备',
    });
    this.send(conn, {
      type: 'hello.ack',
      role: 'mobile',
      serverTime: now,
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    });

    // 立即同步当前状态与在线情况
    const state = this.states.get(pairing.deviceId);
    if (state) this.send(conn, { type: 'state.update', state });
    this.send(conn, {
      type: 'presence.update',
      deviceId: pairing.deviceId,
      online: this.desktops.has(pairing.deviceId),
    });
  }

  private handleMobileHello(conn: Connection, msg: Extract<ClientMessage, { type: 'mobile.hello' }>): void {
    if (conn.identity) {
      this.sendError(conn, 'INVALID_COMMAND', '重复握手', false);
      return;
    }

    const credential = msg.bindingToken === '@cookie' ? conn.mobileCookieToken : msg.bindingToken;
    const binding = credential ? this.store.getBindingByTokenHash(hashToken(credential)) : null;
    if (!binding) {
      this.sendError(conn, 'INVALID_TOKEN', '绑定凭证无效', true);
      return;
    }
    if (binding.revokedAt !== null) {
      this.sendError(conn, 'BINDING_REVOKED', '授权已被撤销', true);
      return;
    }

    const now = this.now();

    // 主屏幕重新打开时旧页面可能还活着；共用授权的页面同时在线，
    // 不能把正常打开误判成令牌失效，否则旧页面会清除新页面共用的存储。
    conn.identity = { kind: 'mobile', deviceId: binding.deviceId, bindingId: binding.id };
    this.addMobile(binding.id, conn);
    this.store.touchBinding(binding.id, now);

    this.send(conn, {
      type: 'hello.ack',
      role: 'mobile',
      serverTime: now,
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    });

    const state = this.states.get(binding.deviceId);
    if (state) this.send(conn, { type: 'state.update', state });
    this.send(conn, {
      type: 'presence.update',
      deviceId: binding.deviceId,
      online: this.desktops.has(binding.deviceId),
    });
  }

  private releasePreview(conn: Connection, token?: string): void {
    if (conn.identity?.kind !== 'mobile') return;
    const desktop = this.desktops.get(conn.identity.deviceId);
    if (desktop?.preview?.owner !== conn || (token && token !== desktop.preview.token)) return;
    const queueToken = desktop.preview.token;
    delete desktop.preview;
    this.send(desktop, { type: 'queue.preview', queueToken, index: null, deadline: this.now() + 3000 });
  }

  private handleQueuePreview(conn: Connection, hint: MobileQueuePreview): void {
    const identity = conn.identity;
    if (identity?.kind !== 'mobile' || !this.isBindingActive(identity.bindingId)) return;
    if (hint.index === null) return this.releasePreview(conn, hint.queueToken);
    const desktop = this.desktops.get(identity.deviceId);
    const now = this.now();
    if (!desktop || conn.visible === false ||
        !allowQueuePreview(hint, this.states.get(identity.deviceId)?.queue, now, conn.previewAt)) return;
    conn.previewAt = now;
    desktop.preview = { owner: conn, token: hint.queueToken };
    this.send(desktop, { type: 'queue.preview', queueToken: hint.queueToken, index: hint.index, deadline: now + 3000 });
  }

  private handleMobileCommand(conn: Connection, command: Command): void {
    const identity = conn.identity;
    if (identity?.kind !== 'mobile') {
      this.sendError(conn, 'NOT_AUTHENTICATED', '仅移动端可下发指令', true);
      return;
    }

    const now = this.now();

    // 关键安全边界：解绑后立即拒绝新指令，包括来自解绑前已建立连接的指令
    if (!this.isBindingActive(identity.bindingId)) {
      this.sendError(conn, 'BINDING_REVOKED', '授权已被撤销', true);
      conn.ws.close(4003, 'revoked');
      return;
    }

    // 防重放：拒绝过旧指令
    if (now - command.issuedAt > COMMAND_MAX_AGE_MS || command.issuedAt - now > COMMAND_MAX_AGE_MS) {
      this.sendError(conn, 'COMMAND_EXPIRED', '指令已过期', false);
      return;
    }

    // 去重：同一 commandId 只转发一次
    const dedupeKey = JSON.stringify([identity.deviceId, command.commandId]);
    if (this.seenCommands.has(dedupeKey)) {
      this.sendError(conn, 'INVALID_COMMAND', '重复指令', false);
      return;
    }

    if (!this.consumeRate(identity.bindingId, now)) {
      this.sendError(conn, 'RATE_LIMITED', '操作过于频繁', false);
      return;
    }

    const desktop = this.desktops.get(identity.deviceId);
    if (!desktop) {
      this.sendError(conn, 'DEVICE_OFFLINE', '电脑当前离线', false);
      return;
    }

    const rejected = queueRequestError(command, this.states.get(identity.deviceId)?.queue, now);
    if (rejected) {
      this.send(conn, { type: 'command.result', result: rejected });
      return;
    }

    this.seenCommands.set(dedupeKey, now);
    this.store.touchBinding(identity.bindingId, now);

    this.send(desktop, { type: 'command.relay', command });
    this.send(conn, { type: 'command.dispatched', commandId: command.commandId });

    // 点歌需要等待播放器切换和真实播放确认。
    const ttl = command.name === 'playQueueItem' || command.name === 'insertQueueItem' ? 25_000 : 15_000;
    const timer = setTimeout(() => this.commandTraces.delete(dedupeKey), ttl);
    timer.unref?.();
    this.commandTraces.set(dedupeKey, {
      commandId: command.commandId,
      desktop,
      page: command.name === 'getQueue'
        ? { token: command.queueToken!, offset: command.queueOffset! } : undefined,
      bindingId: identity.bindingId,
      deviceId: identity.deviceId,
      recvAt: now,
      relayMs: Math.max(0, this.now() - now),
      timer,
    });
  }

  /** 桌面端上报本地耗时。 */
  private handleCommandTiming(
    conn: Connection,
    msg: Extract<ClientMessage, { type: 'desktop.command.timing' }>,
  ): void {
    const identity = conn.identity;
    if (identity?.kind !== 'desktop') return;

    const trace = this.commandTraces.get(JSON.stringify([identity.deviceId, msg.commandId]));
    if (!trace || trace.desktop !== conn || trace.page) return;

    trace.execMs = msg.execMs;
    trace.changeMs = msg.changeMs;
    this.maybeEmitTiming(trace);
  }

  /** 状态确实变化时，把「首次变化」归给该设备最早的一条待计时指令。 */
  private markCommandStateReceived(deviceId: string): void {
    for (const trace of this.commandTraces.values()) {
      if (trace.deviceId !== deviceId || trace.page || trace.desktop !== this.desktops.get(deviceId)) continue;
      if (trace.stateAt !== undefined) continue;
      trace.stateAt = this.now();
      this.maybeEmitTiming(trace);
      return;
    }
  }

  /** 服务端与桌面端数据都齐了才下发，保证一条消息里信息完整。 */
  private maybeEmitTiming(trace: CommandTrace): void {
    if (trace.stateAt === undefined || trace.execMs === undefined || trace.resultMs === undefined) return;

    clearTimeout(trace.timer);
    this.commandTraces.delete(JSON.stringify([trace.deviceId, trace.commandId]));

    const sessions = this.mobiles.get(trace.bindingId);
    if (!sessions) return;

    for (const mobile of sessions) this.send(mobile, {
      type: 'command.timing',
      timing: {
        commandId: trace.commandId,
        relayMs: trace.relayMs,
        resultMs: trace.resultMs,
        stateMs: Math.max(0, trace.stateAt - trace.recvAt),
        execMs: trace.execMs,
        changeMs: trace.changeMs ?? null,
      },
    });
  }

  private handleMobileUnbind(conn: Connection): void {
    const identity = conn.identity;
    if (identity?.kind !== 'mobile') return;

    this.store.revokeBinding(identity.bindingId, identity.deviceId, this.now());
    this.terminateBinding(identity.bindingId, '已解除绑定');
  }

  /**
   * 移动端请求立即同步状态。
   * 转发给桌面端，由桌面端读取真实状态后上报；
   * 桌面端离线时返回设备离线错误。
   */
  private handleStateRequest(conn: Connection): void {
    const identity = conn.identity;
    if (identity?.kind !== 'mobile') return;

    if (!this.isBindingActive(identity.bindingId)) {
      this.sendError(conn, 'BINDING_REVOKED', '授权已被撤销', true);
      conn.ws.close(4003, 'revoked');
      return;
    }

    const desktop = this.desktops.get(identity.deviceId);
    if (!desktop) {
      this.sendError(conn, 'DEVICE_OFFLINE', '电脑当前离线', false);
      return;
    }

    this.send(desktop, { type: 'state.request' });
  }

  // -------------------------------------------------------------------------
  // 辅助
  // -------------------------------------------------------------------------

  private addMobile(bindingId: string, conn: Connection): void {
    const sessions = this.mobiles.get(bindingId) ?? new Set<Connection>();
    sessions.add(conn);
    this.mobiles.set(bindingId, sessions);
  }

  private *mobileConnections(): IterableIterator<Connection> {
    for (const sessions of this.mobiles.values()) yield* sessions;
  }

  /** 绑定是否仍然有效（未被撤销）。 */
  private isBindingActive(bindingId: string): boolean {
    const binding = this.store.getBinding(bindingId);
    return binding !== null && binding.revokedAt === null;
  }

  /** 终止某个绑定的连接并通知。 */
  public revokeMobileBinding(bindingId: string,deviceId: string): void {
    if(this.store.getBinding(bindingId)?.deviceId!==deviceId)return;
    this.store.revokeBinding(bindingId,deviceId,this.now());
    this.terminateBinding(bindingId,'已解除绑定');
  }

  private terminateBinding(bindingId: string, reason: string): void {
    this.rateBuckets.delete(bindingId);
    const sessions = this.mobiles.get(bindingId);
    this.mobiles.delete(bindingId);
    for (const mobile of sessions ?? []) {
      this.releasePreview(mobile);
      this.send(mobile, { type: 'revoked', reason });
      mobile.identity = null;
      mobile.ws.close(4003, 'revoked');
    }
  }

  /** 令牌桶频率限制。 */
  private consumeRate(bindingId: string, now: number): boolean {
    const bucket = this.rateBuckets.get(bindingId) ?? {
      tokens: RATE_BURST,
      updatedAt: now,
    };
    const elapsed = Math.max(0, now - bucket.updatedAt);
    const refill = (elapsed / 1000) * this.ratePerSecond;
    bucket.tokens = Math.min(RATE_BURST, bucket.tokens + refill);
    bucket.updatedAt = now;

    if (bucket.tokens < 1) {
      this.rateBuckets.set(bindingId, bucket);
      return false;
    }

    bucket.tokens -= 1;
    this.rateBuckets.set(bindingId, bucket);
    return true;
  }

  private broadcastPresence(deviceId: string, online: boolean): void {
    for (const mobile of this.mobileConnections()) {
      if (mobile.identity?.kind !== 'mobile') continue;
      if (mobile.identity.deviceId !== deviceId) continue;
      this.send(mobile, { type: 'presence.update', deviceId, online });
    }
  }

  private send(conn: Connection, msg: ServerMessage): void {
    if (conn.ws.readyState !== conn.ws.OPEN) return;
    conn.ws.send(JSON.stringify(msg));
  }

  private sendError(conn: Connection, code: ErrorCode, message: string, fatal: boolean): void {
    this.send(conn, { type: 'error', code, message, fatal });
    if (fatal) conn.ws.close(4002, code);
  }

  // -------------------------------------------------------------------------
  // 心跳与清理
  // -------------------------------------------------------------------------

  private startHeartbeat(): void {
    this.heartbeatTimer = setInterval(() => {
      const now = this.now();
      for (const conn of this.connections) {
        if (conn.ws.readyState !== conn.ws.OPEN) continue;

        if (conn.awaitingPongSince !== null && now - conn.awaitingPongSince > HEARTBEAT_INTERVAL_MS) {
          conn.ws.terminate();
          this.detach(conn);
          continue;
        }
        conn.awaitingPongSince = now;
        this.send(conn, { type: 'ping', ts: now });
      }

      this.pruneSeenCommands(now);
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeatTimer.unref?.();
  }

  /** 清理过期的指令去重记录。 */
  private pruneSeenCommands(now: number): void {
    for (const [key, at] of this.seenCommands) {
      if (now - at > COMMAND_MAX_AGE_MS * 2) this.seenCommands.delete(key);
    }
  }

  // -------------------------------------------------------------------------
  // 设备注册（HTTP 接口调用）
  // -------------------------------------------------------------------------

  /** 注册新设备并返回明文凭证。仅在首次安装时调用一次。 */
  registerDevice(deviceName: string): { deviceId: string; deviceToken: string } {
    const deviceId = generateId('dev');
    const deviceToken = generateToken();
    this.store.createDevice(deviceId, deviceName, deviceToken, this.now());
    return { deviceId, deviceToken };
  }

  /** 列出设备的绑定关系，供桌面端设备管理界面使用。 */
  listBindings(deviceId: string): BindingInfo[] {
    return this.store.listBindings(deviceId).map((b) => ({
      bindingId: b.id,
      clientName: b.clientName,
      boundAt: b.boundAt,
      lastSeenAt: b.lastSeenAt,
      connected: this.mobiles.has(b.id),
    }));
  }

  /** 停止心跳并关闭全部连接。 */
  shutdown(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const conn of this.connections) conn.ws.terminate();
    this.connections.clear();
    this.desktops.clear();
    this.mobiles.clear();
  }
}

export { WS_SUBPROTOCOL };
