import { DurableObject } from 'cloudflare:workers';
import { Buffer } from 'node:buffer';
import {
  parseClientMessage,
  queuePageMatchesState,
  allowQueuePreview,
  type MobileQueuePreview,
  queueRequestError,
  type PlaybackState,
  type Command,
  type CommandResult,
} from '@nmrc/protocol';
import {
  CloudStore,
  type Device,
  type Binding,
  type Pair,
  type Pending,
  type Receipt,
} from './store';
import {
  bearer,
  legacyExchangeAllowed,
  cookie,
  setCookie,
  SESSION_COOKIE,
  PENDING_COOKIE,
  PAIR_TTL,
  LEASE_MS,
  CLOUD_PING,
  CLOUD_PONG,
  generateId,
  generateToken,
  generatePairingCode,
  hashToken,
  safeEqualHex,
  json,
  body,
  text,
  HttpError,
} from './security';
import type { Env } from './index';
import { enrollDevice } from './enrollment';
import { isLanSdp } from './lan';

// 休眠后仍可核对 getQueue 回执。沿用原有收据，只保存请求摘要，不保存歌曲列表。
function pagePrefix(token: string, offset: number): string {
  return 'queue:' + hashToken(JSON.stringify([token, offset])) + ':';
}

interface Attachment {
  role: 'desktop' | 'mobile';
  deviceId: string;
  bindingId?: string;
  epoch: number;
  hello: boolean;
  connectedAt: number;
  lastSeen: number;
  visible?: boolean;
  lanReady?: boolean;
  lan?: { peerId: string; epoch: number; phase: 'open' | 'offered' | 'answered'; expiresAt: number };
  previewId?: string;
  previewAt?: number;
  preview?: { owner: string; token: string };
  origin: string;
  state?: PlaybackState;
  subscribed?: boolean;
  coverRequested?: string;
}

export class RelayHub extends DurableObject<Env> {
  private store: CloudStore;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.store = new CloudStore(ctx.storage.sql);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(CLOUD_PING, CLOUD_PONG));
  }
  private send(ws: WebSocket, message: unknown): boolean {
    try {
      ws.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }
  private identity(ws: WebSocket): Attachment {
    return ws.deserializeAttachment() as Attachment;
  }
  private active(a: Attachment): boolean {
    const d = this.store.device(a.deviceId);
    if (!d || d.revoked_at !== null) return false;
    if (a.role === 'desktop') return d.epoch === a.epoch;
    const b = this.store.binding(a.bindingId!);
    return !!b && b.device_id === a.deviceId && b.revoked_at === null;
  }
  private alive(ws: WebSocket): boolean {
    const a = this.identity(ws);
    const ping = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
    return (
      ws.readyState === 1 && Date.now() - Math.max(a.lastSeen, ping) < LEASE_MS && this.active(a)
    );
  }
  private desktop(id: string): WebSocket | undefined {
    return this.ctx
      .getWebSockets('desktop:' + id)
      .find((ws) => this.identity(ws).hello && this.alive(ws));
  }
  private broadcast(id: string, message: unknown): void {
    for (const ws of this.ctx.getWebSockets('device:' + id)) {
      const a = this.identity(ws);
      if (a.role === 'mobile' && a.hello && this.alive(ws)) this.send(ws, message);
    }
  }
  private error(ws: WebSocket, code: string, message: string, fatal = false): void {
    this.send(ws, { type: 'error', code, message, fatal });
    if (fatal) ws.close(4003, code);
  }
  private mobile(req: Request): Binding | null {
    const token = cookie(req, SESSION_COOKIE);
    const binding = token ? this.store.tokenBinding(token) : null;
    return binding &&
      binding.revoked_at === null &&
      this.store.device(binding.device_id)?.revoked_at === null
      ? binding
      : null;
  }
  private device(req: Request): Device | null {
    const id = req.headers.get('X-Nmrc-Device-Id');
    const token = bearer(req);
    const d = id ? this.store.device(id) : null;
    return d && d.revoked_at === null && token && safeEqualHex(d.token_hash, hashToken(token))
      ? d
      : null;
  }
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (url.pathname.startsWith('/api/admin/')) return await this.admin(req, url.pathname);
      if (url.pathname === '/api/device/register')
        return await enrollDevice(req, this.store, this.ctx.storage, this.env.SELF_ENROLLMENT_ENABLED === 'true');
      if (url.pathname === '/api/internal/device-auth')
        return json({ ok: !!this.device(req) }, this.device(req) ? 200 : 401);
      if (url.pathname === '/ws') return this.upgrade(req);
      if (url.pathname === '/api/session') return await this.session(req);
      if (url.pathname === '/api/pair' && req.method === 'POST') return await this.beginPair(req);
      if (url.pathname === '/api/pair/status' && req.method === 'GET') return this.pairStatus(req);
      const coverId = /^\/api\/cover\/([A-Za-z0-9_-]{1,128})$/.exec(url.pathname)?.[1];
      if (coverId && req.method === 'GET') {
        const identity = this.mobile(req) ?? this.device(req);
        if (!identity) throw new HttpError(401, 'INVALID_TOKEN', '请先绑定电脑');
        const deviceId = 'device_id' in identity ? identity.device_id : identity.id;
        const cover = this.store.first<{ mime_type: string; data: ArrayBuffer }>(
          'SELECT mime_type,data FROM covers WHERE id=? AND device_id=?',
          coverId,
          deviceId,
        );
        if (!cover) throw new HttpError(404, 'NOT_FOUND', '封面不存在');
        return new Response(cover.data, {
          headers: {
            'Content-Type': cover.mime_type,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      throw new HttpError(404, 'NOT_FOUND', '接口不存在');
    } catch (e) {
      return e instanceof HttpError
        ? json({ error: e.code, message: e.message }, e.status)
        : json({ error: 'INTERNAL_ERROR', message: '中转服务暂时不可用' }, 503);
    }
  }
  private upgrade(req: Request): Response {
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      throw new HttpError(426, 'UPGRADE_REQUIRED', '需要 WebSocket 连接');
    if (
      !(req.headers.get('Sec-WebSocket-Protocol') ?? '')
        .split(',')
        .map((x) => x.trim())
        .includes('nmrc.v1')
    )
      throw new HttpError(400, 'PROTOCOL_MISMATCH', '客户端版本不兼容');
    const d = this.device(req);
    const b = d ? null : this.mobile(req);
    if (!d && !b) throw new HttpError(401, 'INVALID_TOKEN', '授权无效');
    const deviceId = d?.id ?? b!.device_id;
    const now = Date.now();
    const a: Attachment = {
      role: d ? 'desktop' : 'mobile',
      deviceId,
      epoch: d?.epoch ?? 0,
      bindingId: b?.id,
      hello: false,
      connectedAt: now,
      lastSeen: now,
      visible: true,
      origin: req.headers.get('X-Orange-Origin') ?? new URL(req.url).origin,
    };
    if (d) {
      this.store.sql.exec('UPDATE devices SET epoch=epoch+1 WHERE id=?', d.id);
      a.epoch = this.store.device(d.id)!.epoch;
      for (const old of this.ctx.getWebSockets('desktop:' + d.id)) {
        this.releaseDesktopLan(old);
        old.close(4001, 'REPLACED');
      }
      this.store.touch('devices', d.id, now);
    } else this.store.touch('bindings', b!.id, now);
    const sockets = new WebSocketPair();
    this.ctx.acceptWebSocket(sockets[1], [
      'device:' + deviceId,
      d ? 'desktop:' + deviceId : 'binding:' + b!.id,
    ]);
    sockets[1].serializeAttachment(a);
    return new Response(null, {
      status: 101,
      webSocket: sockets[0],
      headers: { 'Sec-WebSocket-Protocol': 'nmrc.v1' },
    });
  }
  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    try {
      if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > 256 * 1024) {
        ws.close(1009, 'MESSAGE_TOO_LARGE');
        return;
      }
      const a = this.identity(ws);
      if (!this.active(a)) {
        this.error(ws, 'INVALID_TOKEN', '授权已失效', true);
        return;
      }
      a.lastSeen = Date.now();
      let value: any;
      try {
        value = JSON.parse(raw);
      } catch {
        this.error(ws, 'INVALID_COMMAND', '消息格式不正确');
        return;
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        this.error(ws, 'INVALID_COMMAND', '消息必须是对象');
        return;
      }
      if (typeof value.type === 'string' && /^(desktop|mobile)\.lan\./.test(value.type)) {
        // 可选信令独立于旧版协议。无效或过期信令不得破坏云端遥控。
        if (a.hello && value.type.startsWith(a.role + '.')) {
          ws.serializeAttachment(a);
          this.lanSignal(ws, a, value);
        }
        return;
      }
      if (value.type === 'cloud.presence' && a.role === 'mobile' && a.hello) {
        const wasVisible = a.visible;
        a.visible = value.visible !== false;
        if (a.visible) {
          this.store.touch('bindings', a.bindingId!, Date.now());
          if (!wasVisible) this.advertiseLan(ws, a);
        } else {
          this.releaseLan(ws, a);
          this.releasePreview(a);
        }
        ws.serializeAttachment(a);
        this.presence(ws, a.deviceId);
        this.subscription(a.deviceId);
        return;
      }
      if (value.type === 'desktop.pair.confirm' && a.role === 'desktop' && a.hello) {
        const requestId = text(value.requestId);
        try {
          this.confirmPair(ws, a, requestId, value.approve === true);
          this.send(ws, { type: 'pair.confirmed', requestId, ok: true });
        } catch (e) {
          this.send(ws, { type: 'pair.confirmed', requestId, ok: false });
          if (!(e instanceof HttpError)) throw e;
        }
        return;
      }
      const parsed = parseClientMessage(raw);
      if (!parsed.ok) {
        this.error(ws, 'INVALID_COMMAND', '消息或参数不正确');
        return;
      }
      const msg = parsed.value;
      if (!a.hello) {
        if (
          (a.role === 'desktop' && msg.type !== 'desktop.hello') ||
          (a.role === 'mobile' && msg.type !== 'mobile.hello')
        ) {
          this.error(ws, 'NOT_AUTHENTICATED', '需要先完成握手', true);
          return;
        }
        a.hello = true;
        ws.serializeAttachment(a);
        this.send(ws, {
          type: 'hello.ack',
          role: a.role,
          serverTime: Date.now(),
          heartbeatIntervalMs: 25_000,
          cloudVersion: 1,
          ...(a.role === 'desktop' ? { lanVersion: 1 } : {}),
          epoch: a.epoch,
        });
        if (a.role === 'desktop') {
          this.send(ws, { type: 'state.request' });
          this.broadcast(a.deviceId, {
            type: 'presence.update',
            deviceId: a.deviceId,
            online: true,
          });
          this.subscription(a.deviceId);
          for (const p of this.store.sql
            .exec<
              Pending & Record<string, SqlStorageValue>
            >("SELECT pending.* FROM pending JOIN pairings USING(code_hash) WHERE pairings.device_id=? AND pending.status='pending' AND pending.expires_at>?", a.deviceId, Date.now())
            .toArray())
            this.notifyPair(ws, p);
        } else {
          this.presence(ws, a.deviceId);
          this.sendState(ws, a.deviceId);
          this.subscription(a.deviceId);
          this.advertiseLan(ws, a);
        }
        return;
      }
      ws.serializeAttachment(a);
      if (a.role === 'desktop') {
        switch (msg.type) {
          case 'desktop.state': {
            if (new TextEncoder().encode(JSON.stringify(msg.state)).length > 12_000) {
              this.error(ws, 'INVALID_COMMAND', '状态内容过大');
              return;
            }
            if (!a.state || msg.state.seq >= a.state.seq) {
              a.state = msg.state;
              ws.serializeAttachment(a);
              this.broadcast(a.deviceId, {
                type: 'state.update',
                state: msg.state,
                epoch: a.epoch,
              });
            }
            const coverId = msg.state.track?.coverId;
            if (
              coverId &&
              a.coverRequested !== coverId &&
              !this.store.first(
                'SELECT 1 FROM covers WHERE device_id=? AND id=?',
                a.deviceId,
                coverId,
              )
            ) {
              a.coverRequested = coverId;
              ws.serializeAttachment(a);
              this.send(ws, { type: 'cloud.cover.request', coverId });
            }
            this.store.touch('devices', a.deviceId, Date.now());
            this.subscription(a.deviceId);
            return;
          }
          case 'desktop.command.result':
            this.result(a, msg.result);
            return;
          case 'desktop.command.timing':
            return;
          case 'desktop.pair.request':
            this.offerPair(ws, a);
            return;
          case 'desktop.bindings.list':
            this.bindings(ws, a);
            return;
          case 'desktop.revoke':
            if (this.store.binding(msg.bindingId)?.device_id === a.deviceId) {
              this.store.revoke(msg.bindingId, a.deviceId, Date.now());
              this.terminate(msg.bindingId);
            }
            this.bindings(ws, a);
            return;
          case 'desktop.cover': {
            const bytes = Buffer.from(msg.data, 'base64');
            const digest = hashTokenBytes(bytes);
            // Existing Windows artwork uses the first 32 lowercase hex digits.
            if (
              !bytes.length ||
              bytes.length > 160 * 1024 ||
              (digest !== msg.coverId && digest.slice(0, 32) !== msg.coverId)
            ) {
              this.error(ws, 'INVALID_COMMAND', '封面内容校验失败');
              return;
            }
            this.store.sql.exec(
              'INSERT INTO covers VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING',
              msg.coverId,
              a.deviceId,
              msg.mimeType,
              bytes,
              Date.now(),
            );
            a.coverRequested = undefined;
            ws.serializeAttachment(a);
            this.store.sql.exec(
              'DELETE FROM covers WHERE rowid IN (SELECT rowid FROM covers ORDER BY created_at DESC LIMIT -1 OFFSET 64)',
            );
            return;
          }
        }
      } else {
        switch (msg.type) {
          case 'mobile.queue.preview':
            this.queuePreview(ws, a, msg);
            return;
          case 'mobile.command':
            this.store.touch('bindings', a.bindingId!, Date.now());
            this.command(ws, a, msg.command);
            return;
          case 'mobile.state.request':
            this.store.touch('bindings', a.bindingId!, Date.now());
            this.presence(ws, a.deviceId);
            this.sendState(ws, a.deviceId);
            return;
          case 'mobile.unbind':
            this.store.revoke(a.bindingId!, a.deviceId, Date.now());
            this.notifyBindingRevoked(a.deviceId, a.bindingId!);
            this.terminate(a.bindingId!);
            return;
        }
      }
      if (msg.type !== 'pong') this.error(ws, 'INVALID_COMMAND', '该身份不能发送此消息');
    } catch (error) {
      this.error(
        ws,
        error instanceof HttpError ? error.code : 'INTERNAL_ERROR',
        error instanceof HttpError ? error.message : '消息处理失败',
      );
    }
  }
  private presence(ws: WebSocket, id: string): void {
    this.send(ws, { type: 'presence.update', deviceId: id, online: !!this.desktop(id) });
  }
  private sendState(ws: WebSocket, id: string): void {
    const desktop = this.desktop(id);
    if (!desktop) return;
    // Ask for a fresh timer snapshot even when the socket has a cached state.
    const a = this.identity(desktop);
    if (a.state) this.send(ws, { type: 'state.update', state: a.state, epoch: a.epoch });
    this.send(desktop, { type: 'state.request' });
  }
  private subscription(id: string): void {
    const desktop = this.desktop(id);
    if (!desktop) return;
    const active = this.ctx.getWebSockets('device:' + id).some((ws) => {
      const a = this.identity(ws);
      return a.role === 'mobile' && a.hello && a.visible && this.alive(ws);
    });
    const attachment = this.identity(desktop);
    if (attachment.subscribed !== active) {
      attachment.subscribed = active;
      desktop.serializeAttachment(attachment);
      this.send(desktop, { type: 'cloud.subscription', active });
    }
  }
  // 协商状态只随手机这条 WebSocket 休眠，同一授权的两个标签页也不能互相接管。
  private advertiseLan(ws: WebSocket, a: Attachment): void {
    if (!a.visible || !a.hello || a.lan) return;
    const desktop = this.desktop(a.deviceId);
    if (desktop) {
      const target = this.identity(desktop);
      if (target.lanReady) this.send(ws, { type: 'lan.available', epoch: target.epoch });
    }
  }
  private notifyBindingRevoked(deviceId: string, bindingId: string): void {
    for (const ws of this.ctx.getWebSockets('desktop:' + deviceId)) {
      const desktop = this.identity(ws);
      if (desktop.role === 'desktop' && desktop.hello)
        this.send(ws, { type: 'binding.revoked', bindingId });
    }
  }
  private releaseLan(
    ws: WebSocket,
    a: Attachment,
    desktop?: WebSocket,
    initiator?: 'desktop' | 'mobile',
  ): void {
    if (!a.lan) return;
    desktop ??= this.desktop(a.deviceId);
    const { peerId, epoch } = a.lan;
    delete a.lan;
    if (ws.readyState === 1) {
      ws.serializeAttachment(a);
      if (initiator !== 'mobile') this.send(ws, { type: 'lan.close', peerId });
    }
    if (initiator !== 'desktop' && desktop && this.identity(desktop).epoch === epoch)
      this.send(desktop, { type: 'lan.close', peerId });
  }
  private releaseDesktopLan(desktop: WebSocket): void {
    const a = this.identity(desktop);
    if (!a.lanReady) return;
    for (const ws of this.ctx.getWebSockets('device:' + a.deviceId)) {
      const phone = this.identity(ws);
      if (phone.lan?.epoch === a.epoch) this.releaseLan(ws, phone, desktop);
    }
  }
  private lanSignal(ws: WebSocket, a: Attachment, msg: Record<string, unknown>): void {
    if (!a.hello || ws.readyState !== 1) return;
    const now = Date.now();
    if (a.role === 'desktop') {
      if (msg.type === 'desktop.lan.ready') {
        if (a.lanReady) return;
        a.lanReady = true;
        ws.serializeAttachment(a);
        for (const phone of this.ctx.getWebSockets('device:' + a.deviceId)) {
          const m = this.identity(phone);
          if (m.role === 'mobile' && m.hello && m.visible && this.alive(phone))
            this.send(phone, { type: 'lan.available', epoch: a.epoch });
        }
        return;
      }
      if (
        !a.lanReady ||
        typeof msg.peerId !== 'string' ||
        (msg.type !== 'desktop.lan.offer' && msg.type !== 'desktop.lan.close')
      )
        return;
      for (const phone of this.ctx.getWebSockets('device:' + a.deviceId)) {
        const m = this.identity(phone);
        const peer = m.lan;
        if (!peer || peer.peerId !== msg.peerId || peer.epoch !== a.epoch) continue;
        if (msg.type === 'desktop.lan.close') return this.releaseLan(phone, m, ws, 'desktop');
        if (!m.visible || !this.alive(phone)) return this.releaseLan(phone, m, ws);
        if (peer.phase !== 'open') return;
        if (peer.expiresAt <= now || !isLanSdp(msg.sdp, 'offer')) return this.releaseLan(phone, m, ws);
        peer.phase = 'offered';
        phone.serializeAttachment(m);
        if (!this.send(phone, { type: 'lan.offer', peerId: peer.peerId, sdp: msg.sdp }))
          this.releaseLan(phone, m, ws);
        return;
      }
      return;
    }

    if (!a.visible || !a.bindingId) return;
    const desktop = this.desktop(a.deviceId);
    if (!desktop) {
      if (a.lan) this.releaseLan(ws, a);
      return;
    }
    const target = this.identity(desktop);
    if (a.lan && (a.lan.epoch !== target.epoch || (a.lan.phase !== 'answered' && a.lan.expiresAt <= now)))
      this.releaseLan(ws, a, desktop);
    if (!target.lanReady) return;
    if (msg.type === 'mobile.lan.open') {
      if (a.lan || !this.store.allow('lan:' + a.bindingId, 1, 5, now)) return;
      const peers = this.ctx.getWebSockets('binding:' + a.bindingId).filter((other) => {
        const peer = this.identity(other).lan;
        return (
          peer?.epoch === target.epoch &&
          (peer.phase === 'answered' || peer.expiresAt > now) &&
          this.alive(other)
        );
      });
      if (peers.length >= 4) return;
      const peerId = generateId('peer');
      a.lan = { peerId, epoch: target.epoch, phase: 'open', expiresAt: now + 20_000 };
      ws.serializeAttachment(a);
      if (!this.send(desktop, { type: 'lan.open', peerId, bindingId: a.bindingId }))
        this.releaseLan(ws, a, desktop);
      return;
    }
    const peer = a.lan;
    if (msg.type === 'mobile.lan.close') {
      // Allow cancelling a pending open before the phone learned its peerId.
      if (!peer || msg.peerId === undefined || msg.peerId === peer.peerId)
        return this.releaseLan(ws, a, desktop, 'mobile');
      return;
    }
    if (!peer || peer.peerId !== msg.peerId) return;
    if (msg.type !== 'mobile.lan.answer' || peer.phase !== 'offered') return;
    if (!isLanSdp(msg.sdp, 'answer')) return this.releaseLan(ws, a, desktop);
    peer.phase = 'answered';
    ws.serializeAttachment(a);
    if (!this.send(desktop, { type: 'lan.answer', peerId: peer.peerId, sdp: msg.sdp }))
      this.releaseLan(ws, a, desktop);
  }
  private releasePreview(a: Attachment, token?: string): void {
    if (!a.previewId) return;
    const desktop = this.desktop(a.deviceId);
    if (!desktop) return;
    const target = this.identity(desktop);
    if (target.preview?.owner !== a.previewId || (token && token !== target.preview.token)) return;
    const queueToken = target.preview.token;
    delete target.preview;
    desktop.serializeAttachment(target);
    this.send(desktop, { type: 'queue.preview', queueToken, index: null, epoch: target.epoch, deadline: Date.now() + 3000 });
  }
  private queuePreview(ws: WebSocket, a: Attachment, hint: MobileQueuePreview): void {
    if (hint.index === null) return this.releasePreview(a, hint.queueToken);
    const desktop = this.desktop(a.deviceId);
    if (!desktop || !a.visible) return;
    const target = this.identity(desktop);
    const now = Date.now();
    if (!allowQueuePreview(hint, target.state?.queue, now, a.previewAt)) return;
    a.previewId ??= generateId('preview');
    a.previewAt = now;
    ws.serializeAttachment(a);
    target.preview = { owner: a.previewId, token: hint.queueToken };
    desktop.serializeAttachment(target);
    this.send(desktop, {
      type: 'queue.preview', queueToken: hint.queueToken, index: hint.index, epoch: target.epoch, deadline: now + 3000,
    });
  }
  private command(ws: WebSocket, a: Attachment, c: Command): void {
    const now = Date.now();
    const desktop = this.desktop(a.deviceId);
    if (!desktop) {
      this.presence(ws, a.deviceId);
      this.error(ws, 'DEVICE_OFFLINE', '电脑已离线，指令未发送');
      return;
    }
    if (Math.abs(now - c.issuedAt) > 30_000) {
      this.error(ws, 'COMMAND_EXPIRED', '指令已过期');
      return;
    }
    const prefix = c.name === 'getQueue' ? pagePrefix(c.queueToken!, c.queueOffset!) : '';
    const hash = prefix + hashToken(JSON.stringify(c));
    const old = this.store.first<Receipt>(
      'SELECT * FROM receipts WHERE device_id=? AND command_id=?',
      a.deviceId,
      c.commandId,
    );
    if (old) {
      if (old.binding_id !== a.bindingId || old.payload_hash !== hash) {
        this.error(ws, 'INVALID_COMMAND', '指令 ID 冲突');
        return;
      }
      if (old.result === 'null') this.error(ws, 'COMMAND_EXPIRED', '队列页已发送，请重新请求');
      else if (old.result) this.send(ws, { type: 'command.result', result: JSON.parse(old.result) });
      else this.error(ws, 'COMMAND_EXPIRED', '指令已接收，执行结果尚未确认；请查看真实状态');
      return;
    }
    if (!this.store.allow('command:' + a.bindingId, 10, 20, now)) {
      this.error(ws, 'RATE_LIMITED', '操作过于频繁');
      return;
    }
    this.store.cleanup(now);
    const { epoch, state } = this.identity(desktop);
    const rejected = queueRequestError(c, state?.queue, now);
    if (rejected) {
      this.send(ws, { type: 'command.result', result: rejected });
      return;
    }
    // 仅限制开始执行的时机，不截断桌面端后续的实际播放确认。
    const deadline = now + 5000;
    this.store.sql.exec(
      'INSERT INTO receipts VALUES(?,?,?,?,?,?,NULL,?)',
      c.commandId,
      a.deviceId,
      a.bindingId!,
      epoch,
      hash,
      deadline,
      now,
    );
    if (
      !this.send(desktop, { type: 'command.relay', command: c, epoch, deadline, serverTime: now, bindingId: a.bindingId })
    ) {
      this.error(ws, 'DEVICE_OFFLINE', '电脑连接已断开，执行结果未确认');
      return;
    }
    this.send(ws, { type: 'command.dispatched', commandId: c.commandId });
  }
  private result(a: Attachment, result: CommandResult): void {
    const receipt = this.store.first<Receipt>(
      'SELECT * FROM receipts WHERE device_id=? AND command_id=?',
      a.deviceId,
      result.commandId,
    );
    if (!receipt || receipt.epoch !== a.epoch || receipt.result) return;
    if (result.queue) {
      if (!receipt.payload_hash.startsWith(pagePrefix(result.queue.token, result.queue.offset)) ||
          !queuePageMatchesState(result.queue, a.state?.queue)) return;
    } else if (result.ok && receipt.payload_hash.startsWith('queue:')) return;

    // SQL NULL 表示待回执；JSON null 标记队列页已消费，不缓存或重放曲目。
    this.store.sql.exec(
      'UPDATE receipts SET result=? WHERE device_id=? AND command_id=?',
      JSON.stringify(result.queue ? null : result),
      a.deviceId,
      result.commandId,
    );
    for (const ws of this.ctx.getWebSockets('binding:' + receipt.binding_id))
      if (this.identity(ws).hello && this.alive(ws)) this.send(ws, { type: 'command.result', result });
  }
  private offerPair(ws: WebSocket, a: Attachment): void {
    const code = generatePairingCode();
    const now = Date.now();
    this.store.sql.exec(
      'UPDATE pairings SET expires_at=? WHERE device_id=? AND consumed_at IS NULL',
      now,
      a.deviceId,
    );
    this.store.sql.exec(
      'INSERT INTO pairings VALUES(?,?,?,NULL,0)',
      hashToken(code),
      a.deviceId,
      now + PAIR_TTL,
    );
    this.store.cleanup(now);
    this.send(ws, {
      type: 'pair.offer',
      pairingCode: code,
      pairingUrl: a.origin + '/?pair=' + code,
      expiresAt: now + PAIR_TTL,
    });
  }
  private notifyPair(ws: WebSocket, p: Pending): void {
    this.send(ws, {
      type: 'pair.pending',
      requestId: p.id,
      clientName: p.client_name,
      verifyCode: p.verify_code,
      expiresAt: p.expires_at,
    });
  }
  private confirmPair(ws: WebSocket, a: Attachment, id: string, approve: boolean): void {
    this.ctx.storage.transactionSync(() => {
      const p = this.store.first<Pending>('SELECT * FROM pending WHERE id=?', id);
      const pair = p
        ? this.store.first<Pair>('SELECT * FROM pairings WHERE code_hash=?', p.code_hash)
        : null;
      if (
        !p ||
        !pair ||
        pair.device_id !== a.deviceId ||
        p.status !== 'pending' ||
        pair.consumed_at !== null ||
        Math.min(p.expires_at, pair.expires_at) <= Date.now() ||
        pair.attempts >= 5
      )
        throw new HttpError(400, 'PAIRING_EXPIRED', '配对请求已失效');
      if (!approve) {
        this.store.sql.exec("UPDATE pending SET status='rejected' WHERE id=?", id);
        this.store.sql.exec(
          'UPDATE pairings SET attempts=attempts+1 WHERE code_hash=?',
          p.code_hash,
        );
        return;
      }
      const binding = generateId('bind');
      this.store.sql.exec(
        'UPDATE pairings SET consumed_at=? WHERE code_hash=?',
        Date.now(),
        p.code_hash,
      );
      this.store.sql.exec(
        'INSERT INTO bindings VALUES(?,?,?,?,?,NULL,NULL)',
        binding,
        a.deviceId,
        p.token_hash,
        p.client_name,
        Date.now(),
      );
      this.store.sql.exec(
        "UPDATE pending SET status='approved',binding_id=? WHERE id=?",
        binding,
        id,
      );
    });
    this.bindings(ws, a);
  }
  private bindings(ws: WebSocket, a: Attachment): void {
    const rows = this.store.sql
      .exec<
        Binding & Record<string, SqlStorageValue>
      >('SELECT * FROM bindings WHERE device_id=? AND revoked_at IS NULL ORDER BY bound_at', a.deviceId)
      .toArray();
    this.send(ws, {
      type: 'bindings.list',
      bindings: rows.map((b) => ({
        bindingId: b.id,
        clientName: b.client_name,
        boundAt: b.bound_at,
        lastSeenAt: b.last_seen_at,
        connected: this.ctx
          .getWebSockets('binding:' + b.id)
          .some((s) => this.identity(s).hello && this.alive(s)),
      })),
    });
  }
  private terminate(id: string): void {
    for (const ws of this.ctx.getWebSockets('binding:' + id)) {
      const a = this.identity(ws);
      this.releaseLan(ws, a);
      this.releasePreview(a);
      this.send(ws, { type: 'revoked', reason: '授权已撤销' });
      ws.close(4003, 'REVOKED');
    }
  }
  webSocketClose(ws: WebSocket, code: number): void {
    const a = this.identity(ws);
    try {
      ws.close(code === 1006 ? 1000 : code);
    } catch {}
    if (a.role === 'desktop') {
      this.releaseDesktopLan(ws);
      if (!this.desktop(a.deviceId))
        this.broadcast(a.deviceId, { type: 'presence.update', deviceId: a.deviceId, online: false });
    } else {
      this.releaseLan(ws, a);
      this.releasePreview(a);
      this.subscription(a.deviceId);
    }
  }
  webSocketError(ws: WebSocket): void {
    this.webSocketClose(ws, 1011);
  }
  private async session(req: Request): Promise<Response> {
    if (req.method === 'DELETE') {
      const b = this.mobile(req);
      if (b) {
        this.store.revoke(b.id, b.device_id, Date.now());
        this.notifyBindingRevoked(b.device_id, b.id);
        this.terminate(b.id);
      }
      return json({ ok: true }, 200, { 'Set-Cookie': setCookie(SESSION_COOKIE, '', 0) });
    }
    let b = this.mobile(req);
    let token: string | null = cookie(req, SESSION_COOKIE);
    if (req.method === 'POST') {
      if (!legacyExchangeAllowed(this.env))
        throw new HttpError(403, 'MIGRATION_DISABLED', '授权迁移尚未开放');
      token = text((await body(req)).bindingToken, 256);
      b = this.store.tokenBinding(token);
    } else if (req.method !== 'GET')
      throw new HttpError(405, 'METHOD_NOT_ALLOWED', '请求方法不支持');
    if (!b || b.revoked_at !== null || this.store.device(b.device_id)?.revoked_at !== null)
      throw new HttpError(401, 'INVALID_TOKEN', '授权已失效');
    const h = new Headers();
    if (token) h.set('Set-Cookie', setCookie(SESSION_COOKIE, token, 365 * 86400));
    return json(
      { bindingId: b.id, deviceId: b.device_id, deviceName: this.store.device(b.device_id)!.name },
      200,
      h,
    );
  }
  private async beginPair(req: Request): Promise<Response> {
    if (this.mobile(req))
      throw new HttpError(409, 'ALREADY_BOUND', '当前浏览器已绑定，请直接进入控制页');
    const data = await body(req);
    const code = text(data.pairingCode, 64).toUpperCase();
    const name = text(data.clientName, 64);
    if (
      !this.store.allow(
        'pair-ip:' + hashToken(req.headers.get('CF-Connecting-IP') ?? 'local'),
        1 / 30,
        5,
      )
    )
      throw new HttpError(429, 'RATE_LIMITED', '配对尝试过于频繁，请稍后重试');
    const p = this.store.first<Pair>('SELECT * FROM pairings WHERE code_hash=?', hashToken(code));
    if (!p || p.expires_at <= Date.now() || p.attempts >= 5)
      throw new HttpError(400, 'PAIRING_EXPIRED', '配对码已失效，请在电脑上重新生成');
    if (p.consumed_at !== null) throw new HttpError(400, 'PAIRING_CONSUMED', '配对码已使用');
    const desktop = this.desktop(p.device_id);
    if (!desktop) throw new HttpError(409, 'DEVICE_OFFLINE', '电脑离线，暂时无法确认绑定');
    const count = this.store.first<{ n: number }>(
      "SELECT COUNT(*) n FROM pending WHERE code_hash=? AND status='pending' AND expires_at>?",
      p.code_hash,
      Date.now(),
    )!.n;
    if (count >= 5)
      throw new HttpError(429, 'RATE_LIMITED', '等待确认的请求过多，请重新生成配对码');
    const token = generateToken();
    const id = generateId('pair');
    const bytes = crypto.getRandomValues(new Uint32Array(1));
    const verify = String(bytes[0] % 1_000_000).padStart(6, '0');
    this.store.sql.exec(
      "INSERT INTO pending VALUES(?,?,?,?,?,?,'pending',NULL)",
      id,
      p.code_hash,
      hashToken(token),
      name,
      verify,
      p.expires_at,
    );
    const pending = this.store.first<Pending>('SELECT * FROM pending WHERE id=?', id)!;
    this.notifyPair(desktop, pending);
    return json({ status: 'pending', verifyCode: verify, expiresAt: p.expires_at }, 202, {
      'Set-Cookie': setCookie(PENDING_COOKIE, token, 300),
    });
  }
  private pairStatus(req: Request): Response {
    const token = cookie(req, PENDING_COOKIE);
    const p = token
      ? this.store.first<Pending>('SELECT * FROM pending WHERE token_hash=?', hashToken(token))
      : null;
    if (!p || p.expires_at <= Date.now())
      throw new HttpError(400, 'PAIRING_EXPIRED', '配对请求已过期');
    if (p.status === 'approved') {
      const b = this.store.binding(p.binding_id!);
      if (!b || b.revoked_at !== null) throw new HttpError(401, 'INVALID_TOKEN', '授权已撤销');
      return json({ status: 'approved', deviceName: this.store.device(b.device_id)!.name }, 200, {
        'Set-Cookie': setCookie(SESSION_COOKIE, token!, 365 * 86400),
      });
    }
    const pair = this.store.first<Pair>('SELECT * FROM pairings WHERE code_hash=?', p.code_hash);
    if (!pair || pair.expires_at <= Date.now() || pair.attempts >= 5 || pair.consumed_at !== null)
      throw new HttpError(400, 'PAIRING_EXPIRED', '配对请求已失效');
    return json({ status: p.status, verifyCode: p.verify_code, expiresAt: p.expires_at });
  }
  private async admin(req: Request, path: string): Promise<Response> {
    if (
      this.env.MAINTENANCE_ENABLED !== 'true' ||
      !this.env.MAINTENANCE_TOKEN ||
      !bearer(req) ||
      !safeEqualHex(hashToken(bearer(req)!), hashToken(this.env.MAINTENANCE_TOKEN))
    )
      throw new HttpError(404, 'NOT_FOUND', '接口不存在');
    if (path === '/api/admin/export' && req.method === 'GET') return json(this.store.exportAuth());
    if (path === '/api/admin/import' && req.method === 'POST') {
      const data = await body(req, 1024 * 1024);
      if (this.ctx.getWebSockets().length)
        throw new HttpError(409, 'CONNECTIONS_ACTIVE', '导入前请断开测试客户端');
      this.ctx.storage.transactionSync(() => this.store.importAuth(data));
      return json({ ok: true });
    }
    if (path === '/api/admin/device' && req.method === 'POST') {
      const name = text((await body(req)).deviceName, 64);
      const id = generateId('dev'),
        token = generateToken();
      this.store.sql.exec(
        'INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)',
        id,
        name,
        hashToken(token),
        Date.now(),
      );
      return json({ deviceId: id, deviceToken: token, deviceName: name }, 201);
    }
    if (path === '/api/admin/device/revoke' && req.method === 'POST') {
      const id = text((await body(req)).deviceId);
      for (const desktop of this.ctx.getWebSockets('desktop:' + id)) this.releaseDesktopLan(desktop);
      this.store.sql.exec('UPDATE devices SET revoked_at=? WHERE id=?', Date.now(), id);
      for (const ws of this.ctx.getWebSockets('device:' + id))
        this.error(ws, 'INVALID_TOKEN', '电脑凭证已撤销', true);
      return json({ ok: true });
    }
    throw new HttpError(404, 'NOT_FOUND', '接口不存在');
  }
}

import { createHash } from 'node:crypto';
function hashTokenBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}
