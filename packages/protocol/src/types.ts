/**
 * 跨端共享协议定义。
 *
 * 三个角色：desktop（Windows 客户端）、mobile（网页 PWA / 微信小程序）、server（中转后端）。
 * 通信统一走 WebSocket + JSON 文本帧，字段名使用 camelCase（与 TypeScript 生态一致）。
 *
 * 设计要点：
 * - 能力检测（Capabilities）由桌面端根据播放器实测结果上报，移动端据此动态降级界面，
 *   严禁在前端硬编码「假定支持」的能力。
 * - 状态以桌面端为唯一事实来源（single source of truth），移动端不得本地乐观更新。
 * - 指令必须携带 command_id，用于端到端确认与去重。
 */

export const PROTOCOL_VERSION = 1;

/** 连接角色。 */
export type Role = 'desktop' | 'mobile';

/** 播放状态。桌面端无会话时上报 'idle'。 */
export type PlaybackStatus = 'playing' | 'paused' | 'idle';
export type RepeatMode = 'off' | 'one' | 'all';

/**
 * 播放器能力检测结果。
 * 每一项都对应一个界面元素，移动端必须按此渲染，不得假定全部为 true。
 */
export interface Capabilities {
  /** 播放 / 暂停。 */
  playPause: boolean;
  /** 上一首。 */
  previous: boolean;
  /** 下一首。 */
  next: boolean;
  /** 允许跳转。需同时取得有效进度与 seekToken 才能发起拖动。 */
  seek: boolean;
  /** 播放模式切换（随机 / 循环）。网易云 3.1.43 实测为 false。 */
  playMode: boolean;
  /** 兼容旧客户端：缺省为不可控制。还需相应状态非空才显示入口。 */
  repeatMode?: boolean;
  shuffle?: boolean;
  /** 顺序、单曲、列表与随机共用一个模式选择器。 */
  exclusivePlayMode?: boolean;
  /** 当前可读写播放器的 Windows 混音器音量。 */
  playerVolume: boolean;
  /** 封面可读取。 */
  cover: boolean;
  /** 曲名与歌手可读取。 */
  metadata: boolean;
  /** 专辑信息可读取。网易云 3.1.43 实测为空。 */
  album: boolean;
}

/** 当前曲目信息。 */
export interface Track {
  title: string;
  artist: string;
  /** 专辑名。播放器未上报时为 null，前端需容忍缺失。 */
  album: string | null;
  /** 封面引用 ID；无封面或未缓存时为 null。 */
  coverId: string | null;
}

/** 播放器标识。 */
export interface PlayerInfo {
  /** 适配器 ID，如 'cloudmusic'。 */
  id: string;
  /** 展示名，如「网易云音乐」。 */
  name: string;
}

/** 每页固定长度，最后一页可不足一页。 */
export const QUEUE_PAGE_SIZE = 30;

/** 播放状态仅携带队列摘要。列表内容按需返回给发起请求的绑定。 */
export interface QueueState {
  token: string;
  currentId: string;
  currentIndex: number;
  canPlay: boolean;
  /** 允许显式插播，可能改变队列顺序或唤起播放器。旧客户端缺省禁用。 */
  canInsert?: boolean;
  /** 允许浏览时临时展开并滚动原队列，不表示任何播放授权。 */
  canPreview?: boolean;
  total: number;
}

/** 短时可见位置提示。null 释放当前连接的预定位，不排队、不重发。 */
export interface MobileQueuePreview {
  type: 'mobile.queue.preview';
  queueToken: string;
  index: number | null;
  issuedAt: number;
}

export interface QueuePreviewRelay {
  type: 'queue.preview';
  queueToken: string;
  index: number | null;
  deadline: number;
  epoch?: number;
}

export interface QueueItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
}

export interface QueuePage {
  token: string;
  offset: number;
  total: number;
  items: QueueItem[];
}

/** 播放状态快照。桌面端为唯一事实来源。 */
export interface PlaybackState {
  status: PlaybackStatus;
  /** 无可用播放器会话时为 null。 */
  player: PlayerInfo | null;
  /** 无会话或未播放时为 null。 */
  track: Track | null;
  /** 系统主音量，0-100。 */
  volume: number;
  /** 应用混音器读数，旧端或无唯一会话时缺省。 */
  playerVolume?: number | null;
  playerMuted?: boolean | null;
  /** 系统静音状态。 */
  muted: boolean;
  /** 播放进度（秒）。只读也可上报，缺失时为 null。 */
  position: number | null;
  /** 曲目总时长（秒）。只读也可上报，缺失时为 null。 */
  duration: number | null;
  /** 当前可跳转曲目的标识，旧客户端或只读时间轴可缺省。 */
  seekToken?: string | null;
  queue?: QueueState | null;
  /** 播放器真实上报的循环/随机状态；缺省或 null 表示未知。 */
  repeatMode?: RepeatMode | null;
  shuffleEnabled?: boolean | null;
  /** 能力检测结果。 */
  capabilities: Capabilities;
  /** 桌面端生成该快照的 Unix 毫秒时间戳。 */
  updatedAt: number;
  /** 递增序号，用于移动端丢弃乱序到达的旧状态。 */
  seq: number;

  /**
   * 定时暂停的剩余秒数；未设定为 null。
   * 由桌面端计算，计时也跑在桌面端，因此手机锁屏或断网仍然生效。
   */
  sleepTimerRemainingSec: number | null;
  /** 旧客户端缺省为 false；延长在桌面端按原截止时间原子计算。 */
  sleepTimerCanExtend?: boolean;
}

/** 可下发控制指令。仅允许这些值，服务端做白名单校验。 */
export type CommandName =
  | 'playPause'
  | 'play'
  | 'pause'
  | 'next'
  | 'previous'
  | 'seek'
  | 'getQueue'
  | 'playQueueItem'
  | 'insertQueueItem'
  | 'setVolume'
  | 'setPlayerVolume'
  | 'toggleMute'
  | 'setRepeatMode'
  | 'setShuffle'
  | 'setSleepTimer'
  | 'extendSleepTimer'
  | 'cancelSleepTimer';

/** 控制指令。 */
export interface Command {
  /** 客户端生成的唯一 ID（UUID），用于端到端确认。 */
  commandId: string;
  name: CommandName;
  /** seek 的目标秒数（0–86400 的整数）和拖动开始时的曲目标识。 */
  position?: number;
  seekToken?: string;
  /** 队列指令均绑定队列版本，getQueue 只接受偏移量，点歌和插播只接受曲目 ID。 */
  queueToken?: string;
  queueOffset?: number;
  queueItemId?: string;
  /** setVolume 或 setPlayerVolume 时必填，0-100 的整数。 */
  volume?: number;
  /** setSleepTimer / extendSleepTimer 时必填，1-180 分钟。 */
  minutes?: number;
  repeatMode?: RepeatMode;
  shuffleEnabled?: boolean;
  /** 客户端发出指令的 Unix 毫秒时间戳，服务端用于拒绝过期指令（防重放）。 */
  issuedAt: number;
}

/** 指令执行结果。由桌面端在真实执行后回传。 */
export interface CommandResult {
  commandId: string;
  /** 是否已成功下发到系统。 */
  ok: boolean;
  /** 仅成功的 getQueue 包含当页曲目。 */
  queue?: QueuePage;
  /** 失败原因（用户可读）。 */
  error?: string;
  /** 桌面端完成执行的 Unix 毫秒时间戳。 */
  executedAt: number;
}

// ---------------------------------------------------------------------------
// 客户端 → 服务端
// ---------------------------------------------------------------------------

/** 桌面端握手。deviceToken 为首次注册后服务端签发的长期凭证。 */
export interface DesktopHello {
  type: 'desktop.hello';
  protocolVersion: number;
  deviceId: string;
  deviceToken: string;
  /** 客户端版本，用于服务端兼容判断。 */
  clientVersion: string;
  /** 展示用的设备名。 */
  deviceName: string;
}

/** 桌面端申请一个新的绑定二维码凭证。 */
export interface DesktopPairRequest {
  type: 'desktop.pair.request';
}

/** 桌面端上报播放状态。 */
export interface DesktopStateReport {
  type: 'desktop.state';
  state: PlaybackState;
}

/** 桌面端回传指令执行结果。 */
export interface DesktopCommandResult {
  type: 'desktop.command.result';
  result: CommandResult;
}

/**
 * 桌面端补充指令的本地耗时（诊断用）。
 * 只传本机耗时，不传绝对时间戳，避免跨设备时钟偏差污染数据。
 */
export interface DesktopCommandTiming {
  type: 'desktop.command.timing';
  commandId: string;
  /** 从收到指令到播放器接口返回的耗时。 */
  execMs: number;
  /** 从收到指令到首次检测到状态变化的耗时；未变化为 null。 */
  changeMs: number | null;
}

/** 桌面端撤销某个移动端的授权。 */
export interface DesktopRevoke {
  type: 'desktop.revoke';
  bindingId: string;
}

/** 桌面端查询已绑定的移动端列表。 */
export interface DesktopBindingsList {
  type: 'desktop.bindings.list';
}

/**
 * 桌面端上传封面图片。
 * 封面按内容寻址（coverId 为内容哈希），服务端去重存储。
 */
export interface DesktopCoverUpload {
  type: 'desktop.cover';
  coverId: string;
  mimeType: string;
  /** base64 编码的图片数据。 */
  data: string;
}

/** 移动端凭扫码取得的绑定凭证发起绑定。 */
export interface MobileBind {
  type: 'mobile.bind';
  protocolVersion: number;
  /** 一次性绑定凭证。 */
  pairingCode: string;
  /** 移动端展示名，如「iPhone Safari」。 */
  clientName: string;
}

/** 移动端握手。bindingToken 为绑定成功后服务端签发的长期凭证。 */
export interface MobileHello {
  type: 'mobile.hello';
  protocolVersion: number;
  bindingToken: string;
}

/** 移动端下发控制指令。 */
export interface MobileCommand {
  type: 'mobile.command';
  command: Command;
}

/** 移动端主动解绑。 */
export interface MobileUnbind {
  type: 'mobile.unbind';
}

/**
 * 移动端请求桌面端立即上报当前状态。
 * 用于移动端刚连接、状态丢失或需要重新同步基准时，
 * 不必等待桌面端下一次状态变化。
 */
export interface MobileStateRequest {
  type: 'mobile.state.request';
}

/** 心跳响应。 */
export interface Pong {
  type: 'pong';
  /** 回显服务端 ping 的时间戳。 */
  ts: number;
}

export type ClientMessage =
  | DesktopHello
  | DesktopPairRequest
  | DesktopStateReport
  | DesktopCommandResult
  | DesktopCommandTiming
  | DesktopRevoke
  | DesktopBindingsList
  | DesktopCoverUpload
  | MobileBind
  | MobileHello
  | MobileCommand
  | MobileQueuePreview
  | MobileUnbind
  | MobileStateRequest
  | Pong;

// ---------------------------------------------------------------------------
// 服务端 → 客户端
// ---------------------------------------------------------------------------

/** 握手成功。 */
export interface HelloAck {
  type: 'hello.ack';
  role: Role;
  /** 服务端当前 Unix 毫秒时间戳，供客户端校正时钟偏差。 */
  serverTime: number;
  /** 心跳间隔（毫秒）。 */
  heartbeatIntervalMs: number;
}

/** 绑定凭证已签发。 */
export interface PairOffer {
  type: 'pair.offer';
  /** 一次性配对会话码。有效期由当前中转策略确定，重新生成使旧码失效。 */
  pairingCode: string;
  /** 扫码后打开的完整 URL。 */
  pairingUrl: string;
  /** 凭证过期时间（Unix 毫秒）；0 表示不按时间过期。 */
  expiresAt: number;
}

/** 绑定成功，返回长期凭证。 */
export interface BindSuccess {
  type: 'bind.success';
  /** 长期绑定凭证，仅此一次下发，客户端需持久化。 */
  bindingToken: string;
  bindingId: string;
  deviceId: string;
  deviceName: string;
}

/** 播放状态更新。服务端转发桌面端上报的最新状态。 */
export interface StateUpdate {
  type: 'state.update';
  state: PlaybackState;
}

/** 指令已送达桌面端。 */
export interface CommandDispatched {
  type: 'command.dispatched';
  commandId: string;
}

/** 服务端转发给桌面端的控制指令。 */
export interface CommandRelay {
  type: 'command.relay';
  command: Command;
}

/** 服务端转发给桌面端的状态同步请求。 */
export interface StateRequest {
  type: 'state.request';
}

/** 指令执行结果。 */
export interface CommandResultMessage {
  type: 'command.result';
  result: CommandResult;
}

/**
 * 指令分段耗时（诊断用）。
 *
 * 所有字段都是「本机耗时」，不含绝对时间戳：
 * 手机与电脑时钟不一致时，绝对时间相减会得到负数或虚高的数字。
 * 手机端总耗时由手机自己测量，服务端与桌面端的耗时分别由各自测量后上报。
 */
export interface CommandTiming {
  commandId: string;
  /** 服务端收到指令 → 转发给桌面端。 */
  relayMs: number;
  /** 服务端收到指令 → 收到执行结果。 */
  resultMs: number;
  /** 服务端收到指令 → 收到首个「内容确实变化」的状态；未变化为 null。 */
  stateMs: number | null;
  /** 桌面端执行耗时（播放器接口返回）。 */
  execMs: number | null;
  /** 桌面端收到指令 → 首次检测到状态变化。 */
  changeMs: number | null;
}

/** 指令分段耗时上报。仅在诊断/压测时有意义，界面忽略。 */
export interface CommandTimingMessage {
  type: 'command.timing';
  timing: CommandTiming;
}

/** 设备在线状态变化。 */
export interface PresenceUpdate {
  type: 'presence.update';
  deviceId: string;
  online: boolean;
}

/** 授权被撤销。收到后客户端应清除本地凭证并回到绑定引导。 */
export interface Revoked {
  type: 'revoked';
  reason: string;
}

/** 已绑定移动端列表，响应桌面端的查询。 */
export interface BindingsList {
  type: 'bindings.list';
  bindings: BindingInfo[];
}

/** 心跳。 */
export interface Ping {
  type: 'ping';
  ts: number;
}

/** 错误。code 供程序判断，message 供展示。 */
export interface ErrorMessage {
  type: 'error';
  code: ErrorCode;
  message: string;
  /** 致命错误为 true，客户端应停止重连。 */
  fatal: boolean;
}

export type ServerMessage =
  | HelloAck
  | PairOffer
  | BindSuccess
  | StateUpdate
  | CommandDispatched
  | CommandRelay
  | QueuePreviewRelay
  | StateRequest
  | CommandResultMessage
  | CommandTimingMessage
  | PresenceUpdate
  | Revoked
  | BindingsList
  | Ping
  | ErrorMessage;

// ---------------------------------------------------------------------------
// 错误码
// ---------------------------------------------------------------------------

/**
 * 错误码。前端按 code 分支处理，不解析 message 文本。
 * 与需求「服务端拒绝未授权终端、过期或已使用的绑定凭证」对应。
 */
export type ErrorCode =
  /** 协议版本不兼容。 */
  | 'PROTOCOL_MISMATCH'
  /** 凭证无效或不存在。 */
  | 'INVALID_TOKEN'
  /** 绑定凭证已过期。 */
  | 'PAIRING_EXPIRED'
  /** 绑定凭证已被使用。 */
  | 'PAIRING_CONSUMED'
  /** 授权已被撤销。 */
  | 'BINDING_REVOKED'
  /** 目标设备不在线。 */
  | 'DEVICE_OFFLINE'
  /** 指令不合法（未知指令名或参数越界）。 */
  | 'INVALID_COMMAND'
  /** 指令时间戳过旧，疑似重放。 */
  | 'COMMAND_EXPIRED'
  /** 频率超限。 */
  | 'RATE_LIMITED'
  /** 尚未完成握手。 */
  | 'NOT_AUTHENTICATED'
  /** 服务端内部错误。 */
  | 'INTERNAL_ERROR';

// ---------------------------------------------------------------------------
// 辅助类型与常量
// ---------------------------------------------------------------------------

/** 已绑定移动端信息，供桌面端设备管理界面展示。 */
export interface BindingInfo {
  bindingId: string;
  clientName: string;
  boundAt: number;
  lastSeenAt: number | null;
  /** 当前是否持有活跃连接。 */
  connected: boolean;
}

/** 全部能力均不支持时的默认值。新增适配器时应从实测结果覆盖。 */
export const NO_CAPABILITIES: Capabilities = Object.freeze({
  playPause: false,
  previous: false,
  next: false,
  seek: false,
  playMode: false,
  playerVolume: false,
  cover: false,
  metadata: false,
  album: false,
});

/** 空状态快照。 */
export function idleState(seq: number, now: number): PlaybackState {
  return {
    status: 'idle',
    player: null,
    track: null,
    volume: 0,
    muted: false,
    position: null,
    duration: null,
    capabilities: { ...NO_CAPABILITIES },
    updatedAt: now,
    seq,
    sleepTimerRemainingSec: null,
  };
}

/** 合法指令名集合，服务端与桌面端共用做白名单校验。 */
export const COMMAND_NAMES: readonly CommandName[] = Object.freeze([
  'playPause',
  'play',
  'pause',
  'next',
  'previous',
  'seek',
  'getQueue',
  'playQueueItem',
  'insertQueueItem',
  'setVolume',
  'setPlayerVolume',
  'toggleMute',
  'setRepeatMode',
  'setShuffle',
  'setSleepTimer',
  'extendSleepTimer',
  'cancelSleepTimer',
]);

/** 指令允许的最大时间漂移（毫秒）。超出即视为重放或时钟异常。 */
export const COMMAND_MAX_AGE_MS = 30_000;

/** 心跳间隔（毫秒）。 */
export const HEARTBEAT_INTERVAL_MS = 25_000;

/** 旧 Node 服务的绑定策略：0 表示不自动过期。云端使用独立的 5 分钟期限。 */
export const PAIRING_TTL_MS = 0;

/** WebSocket 子协议标识。 */
export const WS_SUBPROTOCOL = 'nmrc.v1';
