/**
 * 协议消息的运行时校验。
 *
 * 服务端不信任任何客户端输入：所有消息必须先通过本模块校验，
 * 未通过的一律拒绝，不做「尽力解析」。
 * 客户端同样校验服务端消息，避免异常数据破坏界面。
 */

import {
  COMMAND_NAMES,
  QUEUE_PAGE_SIZE,
  type QueueItem,
  type QueuePage,
  type QueueState,
  type MobileQueuePreview,
  PROTOCOL_VERSION,
  type Capabilities,
  type ClientMessage,
  type Command,
  type CommandName,
  type CommandResult,
  type ErrorCode,
  type BindingInfo,
  type PlaybackState,
  type PlaybackStatus,
  type RepeatMode,
  type PlayerInfo,
  type ServerMessage,
  type Track,
} from './types.js';

/** 合法错误码集合，用于校验服务端 error 消息。 */
const ERROR_CODES = new Set<string>([
  'PROTOCOL_MISMATCH',
  'INVALID_TOKEN',
  'PAIRING_EXPIRED',
  'PAIRING_CONSUMED',
  'BINDING_REVOKED',
  'DEVICE_OFFLINE',
  'INVALID_COMMAND',
  'COMMAND_EXPIRED',
  'RATE_LIMITED',
  'NOT_AUTHENTICATED',
  'INTERNAL_ERROR',
]);

export interface ValidationOk<T> {
  ok: true;
  value: T;
}

export interface ValidationError {
  ok: false;
  reason: string;
}

export type ValidationResult<T> = ValidationOk<T> | ValidationError;

function fail<T>(reason: string): ValidationResult<T> {
  return { ok: false, reason };
}

function ok<T>(value: T): ValidationResult<T> {
  return { ok: true, value };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function isSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && Number.isSafeInteger(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/** 字符串长度上限，防止超大消息耗尽内存。 */
const MAX_STRING_LEN = 512;
const MAX_CLIENT_NAME_LEN = 64;

/** 160 KiB 图片编码后仍小于 WebSocket 的 256 KiB 消息上限。 */
const MAX_COVER_BASE64_LEN = Math.ceil((160 * 1024) / 3) * 4;

/** 允许的封面 MIME 类型。 */
const MIME_TYPE_SET = new Set<string>(['image/jpeg', 'image/png', 'image/webp', 'image/bmp']);

/** 拒绝过长字符串。 */
function isBoundedString(v: unknown, max = MAX_STRING_LEN): v is string {
  return typeof v === 'string' && v.length <= max;
}

/** 有界且非空的字符串。用于凭证、ID 等不得为空字段。 */
function isNonEmptyBoundedString(v: unknown, max = MAX_STRING_LEN): v is string {
  return isBoundedString(v, max) && v.length > 0;
}

// ---------------------------------------------------------------------------
// 指令校验
// ---------------------------------------------------------------------------

const COMMAND_NAME_SET = new Set<string>(COMMAND_NAMES);

export function isCommandName(v: unknown): v is CommandName {
  return typeof v === 'string' && COMMAND_NAME_SET.has(v);
}

function isVersionToken(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

function isQueueId(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
}

function isQueueTotal(value: unknown): value is number {
  return isSafeInt(value) && value >= 1 && value <= 10_000;
}

function isQueueOffset(value: unknown): value is number {
  return isSafeInt(value) && value >= 0 && value < 10_000 && value % QUEUE_PAGE_SIZE === 0;
}

function validateQueueState(raw: unknown): ValidationResult<QueueState> {
  if (!isRecord(raw)) return fail('queue 必须为对象');
  const { token, currentId, currentIndex, canPlay, canInsert, canPreview, total } = raw;
  if (!isVersionToken(token) || !isQueueId(currentId) || !isQueueTotal(total) ||
      !isSafeInt(currentIndex) || currentIndex < 0 || currentIndex >= total ||
      typeof canPlay !== 'boolean' || (canInsert !== undefined && typeof canInsert !== 'boolean') ||
      (canPreview !== undefined && typeof canPreview !== 'boolean'))
    return fail('队列摘要非法');
  return ok({ token, currentId, currentIndex, canPlay, total, ...(canInsert !== undefined ? { canInsert } : {}),
    ...(canPreview !== undefined ? { canPreview } : {}) });
}

function isPreviewIndex(index: unknown): index is number | null {
  return index === null || (isSafeInt(index) && index >= 0 && index < 10_000);
}

/** 仅限实时浏览，旧位置直接丢弃。释放由中继按连接归属单独处理。 */
export function allowQueuePreview(
  hint: MobileQueuePreview, queue: QueueState | null | undefined, now: number, last?: number,
): boolean {
  return !!queue?.canPlay && queue.canPreview === true && queue.token === hint.queueToken &&
    hint.index !== null && hint.index < queue.total && Math.abs(now - hint.issuedAt) <= 3000 &&
    (last === undefined || now - last >= 180);
}

function queueText(value: unknown): value is string {
  return isNonEmptyBoundedString(value, 256) && value.trim().length > 0;
}

function validateQueuePage(raw: unknown): ValidationResult<QueuePage> {
  if (!isRecord(raw)) return fail('缺少队列页');
  const { token, offset, total, items } = raw;
  if (!isVersionToken(token) || !isQueueTotal(total) || !isQueueOffset(offset) || offset >= total ||
      !Array.isArray(items) || items.length !== Math.min(QUEUE_PAGE_SIZE, total - offset))
    return fail('队列页参数非法');
  const page: QueueItem[] = [];
  const ids = new Set<string>();
  for (const item of items) {
    if (!isRecord(item)) return fail('队列曲目必须为对象');
    const { id, title, artist, album, duration } = item;
    if (!isQueueId(id) || ids.has(id) || !queueText(title) || !queueText(artist) ||
        !queueText(album) || !isFiniteNumber(duration) || duration <= 0 || duration > 86_400)
      return fail('队列曲目信息非法或重复');
    ids.add(id);
    page.push({ id, title, artist, album, duration });
  }
  return ok({ token, offset, total, items: page });
}

/** 中继使用最近的真实摘要做初筛。桌面端执行前仍须核对实时队列和曲目归属。 */
export function queueRequestError(
  command: Command, queue: QueueState | null | undefined, now: number,
): CommandResult | undefined {
  if (command.name !== 'getQueue' && command.name !== 'playQueueItem' && command.name !== 'insertQueueItem') return;
  let error: string;
  if (!queue || command.queueToken !== queue.token ||
      (command.name === 'getQueue' && (command.queueOffset ?? Infinity) >= queue.total))
    error = '播放队列已变化，请刷新后重试';
  else if (command.name !== 'getQueue' && !queue.canPlay)
    error = '当前播放队列仅可查看';
  else if (command.name === 'insertQueueItem' && queue.canInsert !== true)
    error = '当前播放器不支持插播';
  else if (command.name === 'insertQueueItem' && command.queueItemId === queue.currentId)
    error = '不能插播当前曲目';
  else return;
  return { commandId: command.commandId, ok: false, error, executedAt: now };
}

/** 翻页期间允许自然切歌，但页内曲目和最新摘要必须指向同一版本、同一位置。 */
export function queuePageMatchesState(page: QueuePage, queue: QueueState | null | undefined): boolean {
  if (!queue || page.token !== queue.token || page.total !== queue.total) return false;
  return page.items.every((item, index) =>
    (item.id === queue.currentId) === (page.offset + index === queue.currentIndex));
}

export function validateCommand(raw: unknown): ValidationResult<Command> {
  if (!isRecord(raw)) return fail('command 必须为对象');

  const { commandId, name, position, seekToken, volume, minutes, repeatMode, shuffleEnabled, issuedAt } = raw;

  if (!isNonEmptyString(commandId) || commandId.length > 64) {
    return fail('commandId 缺失或超长');
  }
  if (!isCommandName(name)) {
    return fail(`未知指令名: ${String(name)}`);
  }
  if (!isSafeInt(issuedAt) || issuedAt <= 0) {
    return fail('issuedAt 必须为正整数时间戳');
  }

  const { queueToken, queueOffset, queueItemId } = raw;
  if (name === 'getQueue' || name === 'playQueueItem' || name === 'insertQueueItem') {
    if (!isVersionToken(queueToken)) return fail('queueToken 非法');
    if (Object.keys(raw).some(key => !['name', 'commandId', 'issuedAt', 'queueToken',
        name === 'getQueue' ? 'queueOffset' : 'queueItemId'].includes(key)))
      return fail('队列指令参数不匹配');
    if (name === 'getQueue') {
      if (!isQueueOffset(queueOffset)) return fail('queueOffset 非法');
      return ok({ commandId, name, queueToken, queueOffset, issuedAt });
    }
    if (!isQueueId(queueItemId)) return fail('queueItemId 非法');
    return ok({ commandId, name, queueToken, queueItemId, issuedAt });
  }
  if (queueToken !== undefined || queueOffset !== undefined || queueItemId !== undefined)
    return fail('指令不接受队列参数');

  if (name === 'seek') {
    if (!isSafeInt(position) || position < 0 || position > 86_400) return fail('seek 的 position 必须为 0-86400 的整数');
    if (!isVersionToken(seekToken)) return fail('seek 的 seekToken 非法');
    if (volume !== undefined || minutes !== undefined || repeatMode !== undefined || shuffleEnabled !== undefined)
      return fail('seek 参数不匹配');
    return ok({ commandId, name, position, seekToken, issuedAt });
  }
  if (position !== undefined || seekToken !== undefined) return fail(`${name} 不接受跳转参数`);

  if (name === 'setRepeatMode') {
    if (!isRepeatMode(repeatMode)) return fail('setRepeatMode 的 repeatMode 必须为 off / one / all');
    if (volume !== undefined || minutes !== undefined || shuffleEnabled !== undefined) return fail('setRepeatMode 参数不匹配');
    return ok({ commandId, name, repeatMode, issuedAt });
  }
  if (name === 'setShuffle') {
    if (typeof shuffleEnabled !== 'boolean') return fail('setShuffle 的 shuffleEnabled 必须为布尔值');
    if (volume !== undefined || minutes !== undefined || repeatMode !== undefined) return fail('setShuffle 参数不匹配');
    return ok({ commandId, name, shuffleEnabled, issuedAt });
  }
  if (repeatMode !== undefined || shuffleEnabled !== undefined) return fail(`${name} 不接受播放模式参数`);

  if (name === 'setVolume' || name === 'setPlayerVolume') {
    if (!isSafeInt(volume) || volume < 0 || volume > 100) {
      return fail(`${name} 的 volume 必须为 0-100 的整数`);
    }
    if (minutes !== undefined) return fail(`${name} 不接受 minutes 参数`);
    return ok({ commandId, name, volume, issuedAt });
  }

  if (name === 'setSleepTimer' || name === 'extendSleepTimer') {
    if (!isSafeInt(minutes) || minutes < 1 || minutes > 180) {
      return fail(`${name} 的 minutes 必须为 1-180 的整数`);
    }
    if (volume !== undefined) return fail(`${name} 不接受 volume 参数`);
    return ok({ commandId, name, minutes, issuedAt });
  }

  if (volume !== undefined) {
    return fail(`${name} 指令不接受 volume 参数`);
  }
  if (minutes !== undefined) {
    return fail(`${name} 指令不接受 minutes 参数`);
  }
  return ok({ commandId, name, issuedAt });
}

// ---------------------------------------------------------------------------
// 播放状态校验
// ---------------------------------------------------------------------------

const STATUS_SET = new Set<string>(['playing', 'paused', 'idle']);
function isRepeatMode(value: unknown): value is RepeatMode {
  return value === 'off' || value === 'one' || value === 'all';
}

function validateTrack(raw: unknown): ValidationResult<Track> {
  if (raw === null) return ok(null as unknown as Track);
  if (!isRecord(raw)) return fail('track 必须为对象或 null');

  const { title, artist, album, coverId } = raw;
  if (!isNonEmptyBoundedString(title)) return fail('track.title 缺失、为空或超长');
  if (!isBoundedString(artist)) return fail('track.artist 缺失或超长');
  if (album !== null && !isBoundedString(album)) return fail('track.album 非法');
  if (coverId !== null && !isNonEmptyBoundedString(coverId, 128)) return fail('track.coverId 非法');

  return ok({ title, artist, album: album ?? null, coverId: coverId ?? null });
}

function validatePlayer(raw: unknown): ValidationResult<PlayerInfo> {
  if (raw === null) return ok(null as unknown as PlayerInfo);
  if (!isRecord(raw)) return fail('player 必须为对象或 null');

  const { id, name } = raw;
  if (!isNonEmptyBoundedString(id, 64)) return fail('player.id 缺失、为空或超长');
  if (!isNonEmptyBoundedString(name, 64)) return fail('player.name 缺失、为空或超长');
  return ok({ id, name });
}

function validateCapabilities(raw: unknown): ValidationResult<Capabilities> {
  if (!isRecord(raw)) return fail('capabilities 必须为对象');

  const keys = [
    'playPause',
    'previous',
    'next',
    'seek',
    'playMode',
    'playerVolume',
    'cover',
    'metadata',
    'album',
  ] as const;

  const result = {} as Capabilities;
  for (const key of keys) {
    const v = raw[key];
    if (typeof v !== 'boolean') return fail(`capabilities.${String(key)} 必须为布尔值`);
    result[key] = v;
  }
  for (const key of ['repeatMode', 'shuffle', 'exclusivePlayMode'] as const) {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') return fail(`capabilities.${key} 必须为布尔值`);
    if (raw[key] !== undefined) result[key] = raw[key];
  }
  return ok(result);
}

export function validatePlaybackState(raw: unknown): ValidationResult<PlaybackState> {
  if (!isRecord(raw)) return fail('state 必须为对象');

  const { status, player, track, volume, muted, playerVolume, playerMuted, position, duration, seekToken, capabilities, updatedAt, seq, sleepTimerRemainingSec,
    repeatMode, shuffleEnabled, sleepTimerCanExtend } =
    raw;

  if (typeof status !== 'string' || !STATUS_SET.has(status)) {
    return fail('state.status 非法');
  }

  const playerResult = validatePlayer(player);
  if (!playerResult.ok) return playerResult;

  const trackResult = validateTrack(track);
  if (!trackResult.ok) return trackResult;

  if (!isSafeInt(volume) || volume < 0 || volume > 100) {
    return fail('state.volume 必须为 0-100 的整数');
  }
  if (typeof muted !== 'boolean') return fail('state.muted 必须为布尔值');

  if (position !== null && (!isFiniteNumber(position) || position < 0)) {
    return fail('state.position 非法');
  }
  if (duration !== null && (!isFiniteNumber(duration) || duration < 0)) {
    return fail('state.duration 非法');
  }

  const capResult = validateCapabilities(capabilities);
  if (!capResult.ok) return capResult;
  if (seekToken != null && (!isVersionToken(seekToken) || !capResult.value.seek ||
      position === null || duration === null || duration <= 0 || position > duration)) {
    return fail('state.seekToken 非法或缺少可跳转的有效时间轴');
  }
  let queue: QueueState | null | undefined;
  if (raw.queue != null) {
    const checked = validateQueueState(raw.queue);
    if (!checked.ok) return checked;
    if (playerResult.value?.id !== 'cloudmusic' || !trackResult.value || status === 'idle')
      return fail('队列缺少有效的网易云播放会话');
    queue = checked.value;
  } else if (raw.queue === null) queue = null;
  if (playerVolume != null && (!isSafeInt(playerVolume) || playerVolume < 0 || playerVolume > 100 ||
      !capResult.value.playerVolume || playerResult.value?.id !== 'cloudmusic')) {
    return fail('state.playerVolume 非法或与播放器能力不匹配');
  }
  if (playerMuted != null && (typeof playerMuted !== 'boolean' || playerVolume == null)) {
    return fail('state.playerMuted 非法');
  }

  if (!isSafeInt(updatedAt) || updatedAt <= 0) return fail('state.updatedAt 非法');
  if (!isSafeInt(seq) || seq < 0) return fail('state.seq 非法');
  if (repeatMode != null && !isRepeatMode(repeatMode)) return fail('state.repeatMode 非法');
  if (shuffleEnabled != null && typeof shuffleEnabled !== 'boolean') return fail('state.shuffleEnabled 非法');
  if (capResult.value.exclusivePlayMode && (!capResult.value.playMode || !capResult.value.repeatMode ||
      !capResult.value.shuffle || repeatMode == null || shuffleEnabled == null ||
      (shuffleEnabled && repeatMode !== 'off'))) return fail('互斥播放模式状态不完整或冲突');
  if (sleepTimerCanExtend !== undefined && typeof sleepTimerCanExtend !== 'boolean') return fail('state.sleepTimerCanExtend 非法');

  // 兼容旧客户端：缺省视为未设定定时
  const timerRaw = sleepTimerRemainingSec ?? null;
  if (timerRaw !== null && (!isSafeInt(timerRaw) || timerRaw < 0 || timerRaw > 24 * 3600)) {
    return fail('state.sleepTimerRemainingSec 非法');
  }

  return ok({
    status: status as PlaybackStatus,
    player: playerResult.value,
    track: trackResult.value,
    volume,
    muted,
    ...(playerVolume != null ? { playerVolume } : {}),
    ...(playerMuted != null ? { playerMuted } : {}),
    position: position ?? null,
    duration: duration ?? null,
    ...(seekToken !== undefined ? { seekToken } : {}),
    ...(queue !== undefined ? { queue } : {}),
    capabilities: capResult.value,
    updatedAt,
    seq,
    ...(repeatMode !== undefined ? { repeatMode: repeatMode as RepeatMode | null } : {}),
    ...(shuffleEnabled !== undefined ? { shuffleEnabled: shuffleEnabled as boolean | null } : {}),
    sleepTimerRemainingSec: timerRaw,
    ...(sleepTimerCanExtend !== undefined ? { sleepTimerCanExtend } : {}),
  });
}

export function validateCommandResult(raw: unknown): ValidationResult<CommandResult> {
  if (!isRecord(raw)) return fail('result 必须为对象');

  const { commandId, ok: okFlag, error, executedAt } = raw;
  if (!isNonEmptyString(commandId) || commandId.length > 64) return fail('result.commandId 非法');
  if (typeof okFlag !== 'boolean') return fail('result.ok 必须为布尔值');
  // error 允许缺省、null 或字符串：桌面端在成功时可能序列化为 null
  if (error !== undefined && error !== null && !isBoundedString(error)) {
    return fail('result.error 非法');
  }
  if (!isSafeInt(executedAt) || executedAt <= 0) return fail('result.executedAt 非法');

  const result: CommandResult = { commandId, ok: okFlag, executedAt };
  if (raw.queue !== undefined) {
    if (!okFlag || error != null) return fail('失败回执不能携带队列');
    const checked = validateQueuePage(raw.queue);
    if (!checked.ok) return checked;
    result.queue = checked.value;
  }
  if (typeof error === 'string') result.error = error;
  return ok(result);
}

// ---------------------------------------------------------------------------
// 顶层消息校验
// ---------------------------------------------------------------------------

/** 解析并校验客户端消息的 JSON 文本。 */
export function parseClientMessage(text: string): ValidationResult<ClientMessage> {
  if (text.length > 256 * 1024) return fail('消息过大');

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('JSON 解析失败');
  }
  if (!isRecord(raw)) return fail('消息必须为对象');

  const type = raw['type'];
  if (!isNonEmptyString(type)) return fail('缺少 type');
  // Windows 序列化器可能将整页中文编码成 \\uXXXX。只有合法队列页和封面能超过常规上限。
  const queueResult = type === 'desktop.command.result' && isRecord(raw.result) && isRecord(raw.result.queue);
  if (type !== 'desktop.cover' && !queueResult && text.length > 64 * 1024) return fail('消息过大');

  switch (type) {
    case 'desktop.hello': {
      if (raw['protocolVersion'] !== PROTOCOL_VERSION) {
        return fail(`协议版本不兼容，期望 ${PROTOCOL_VERSION}`);
      }
      const deviceId = raw['deviceId'];
      const deviceToken = raw['deviceToken'];
      const clientVersion = raw['clientVersion'];
      const deviceName = raw['deviceName'];
      if (!isNonEmptyBoundedString(deviceId, 64)) return fail('deviceId 缺失、为空或超长');
      if (!isNonEmptyBoundedString(deviceToken, 256)) return fail('deviceToken 缺失、为空或超长');
      if (!isNonEmptyBoundedString(clientVersion, 32)) return fail('clientVersion 缺失、为空或超长');
      if (!isNonEmptyBoundedString(deviceName, MAX_CLIENT_NAME_LEN)) {
        return fail('deviceName 缺失、为空或超长');
      }
      return ok({ type, protocolVersion: PROTOCOL_VERSION, deviceId, deviceToken, clientVersion, deviceName });
    }

    case 'desktop.pair.request':
      return ok({ type });

    case 'desktop.state': {
      const stateResult = validatePlaybackState(raw['state']);
      if (!stateResult.ok) return stateResult;
      return ok({ type, state: stateResult.value });
    }

    case 'desktop.command.result': {
      const resultResult = validateCommandResult(raw['result']);
      if (!resultResult.ok) return resultResult;
      return ok({ type, result: resultResult.value });
    }

    case 'desktop.command.timing': {
      const commandId = raw['commandId'];
      const execMs = raw['execMs'];
      const changeMs = raw['changeMs'];
      if (!isNonEmptyBoundedString(commandId, 64)) return fail('timing.commandId 非法');
      if (!isSafeInt(execMs) || execMs < 0 || execMs > 60_000) return fail('timing.execMs 非法');
      if (changeMs !== null && (!isSafeInt(changeMs) || changeMs < 0 || changeMs > 60_000)) {
        return fail('timing.changeMs 非法');
      }
      return ok({ type, commandId, execMs, changeMs: changeMs ?? null });
    }

    case 'desktop.revoke': {
      const bindingId = raw['bindingId'];
      if (!isNonEmptyBoundedString(bindingId, 64)) return fail('bindingId 缺失、为空或超长');
      return ok({ type, bindingId });
    }

    case 'desktop.bindings.list':
      return ok({ type });

    case 'desktop.cover': {
      const coverId = raw['coverId'];
      const mimeType = raw['mimeType'];
      const data = raw['data'];
      if (!isNonEmptyBoundedString(coverId, 128)) return fail('coverId 缺失、为空或超长');
      if (!isNonEmptyBoundedString(mimeType, 64)) return fail('mimeType 缺失、为空或超长');
      if (!MIME_TYPE_SET.has(mimeType)) return fail(`不支持的图片类型: ${mimeType}`);
      if (!isNonEmptyString(data)) return fail('data 缺失');
      // 与桌面编码预算、WebSocket 帧上限一致。
      if (data.length > MAX_COVER_BASE64_LEN) return fail('封面数据过大');
      return ok({ type, coverId, mimeType, data });
    }

    case 'mobile.bind': {
      if (raw['protocolVersion'] !== PROTOCOL_VERSION) {
        return fail(`协议版本不兼容，期望 ${PROTOCOL_VERSION}`);
      }
      const pairingCode = raw['pairingCode'];
      const clientName = raw['clientName'];
      if (!isNonEmptyBoundedString(pairingCode, 64)) return fail('pairingCode 缺失、为空或超长');
      if (!isNonEmptyBoundedString(clientName, MAX_CLIENT_NAME_LEN)) {
        return fail('clientName 缺失、为空或超长');
      }
      return ok({ type, protocolVersion: PROTOCOL_VERSION, pairingCode, clientName });
    }

    case 'mobile.hello': {
      if (raw['protocolVersion'] !== PROTOCOL_VERSION) {
        return fail(`协议版本不兼容，期望 ${PROTOCOL_VERSION}`);
      }
      const bindingToken = raw['bindingToken'];
      if (!isNonEmptyBoundedString(bindingToken, 256)) return fail('bindingToken 缺失、为空或超长');
      return ok({ type, protocolVersion: PROTOCOL_VERSION, bindingToken });
    }

    case 'mobile.queue.preview': {
      const { queueToken, index, issuedAt } = raw;
      if (!isVersionToken(queueToken) || !isPreviewIndex(index) || !isSafeInt(issuedAt) || issuedAt <= 0 ||
          Object.keys(raw).some(key => !['type', 'queueToken', 'index', 'issuedAt'].includes(key)))
        return fail('队列预定位参数非法');
      return ok({ type, queueToken, index, issuedAt });
    }

    case 'mobile.command': {
      const commandResult = validateCommand(raw['command']);
      if (!commandResult.ok) return commandResult;
      return ok({ type, command: commandResult.value });
    }

    case 'mobile.unbind':
      return ok({ type });

    case 'mobile.state.request':
      return ok({ type });

    case 'pong': {
      const ts = raw['ts'];
      if (!isSafeInt(ts)) return fail('pong.ts 非法');
      return ok({ type, ts });
    }

    default:
      return fail(`未知消息类型: ${type}`);
  }
}

// ---------------------------------------------------------------------------
// 服务端消息校验（客户端使用）
// ---------------------------------------------------------------------------

/**
 * 解析并校验服务端消息。
 * 客户端不假定服务端一定正确：结构不符的消息直接丢弃，避免界面被异常数据破坏。
 */
export function parseServerMessage(text: string): ValidationResult<ServerMessage> {
  if (text.length > 256 * 1024) return fail('消息过大');

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail('JSON 解析失败');
  }
  if (!isRecord(raw)) return fail('消息必须为对象');

  const type = raw['type'];
  if (!isNonEmptyString(type)) return fail('缺少 type');

  switch (type) {
    case 'hello.ack': {
      const role = raw['role'];
      if (role !== 'desktop' && role !== 'mobile') return fail('role 非法');
      if (!isSafeInt(raw['serverTime'])) return fail('serverTime 非法');
      if (!isSafeInt(raw['heartbeatIntervalMs'])) return fail('heartbeatIntervalMs 非法');
      return ok({
        type,
        role,
        serverTime: raw['serverTime'],
        heartbeatIntervalMs: raw['heartbeatIntervalMs'],
      });
    }

    case 'pair.offer': {
      const pairingCode = raw['pairingCode'];
      const pairingUrl = raw['pairingUrl'];
      const expiresAt = raw['expiresAt'];
      if (!isNonEmptyBoundedString(pairingCode, 64)) return fail('pairingCode 非法');
      if (!isNonEmptyBoundedString(pairingUrl, 512)) return fail('pairingUrl 非法');
      if (!isSafeInt(expiresAt)) return fail('expiresAt 非法');
      return ok({ type, pairingCode, pairingUrl, expiresAt });
    }

    case 'bind.success': {
      const bindingToken = raw['bindingToken'];
      const bindingId = raw['bindingId'];
      const deviceId = raw['deviceId'];
      const deviceName = raw['deviceName'];
      if (!isNonEmptyBoundedString(bindingToken, 256)) return fail('bindingToken 非法');
      if (!isNonEmptyBoundedString(bindingId, 64)) return fail('bindingId 非法');
      if (!isNonEmptyBoundedString(deviceId, 64)) return fail('deviceId 非法');
      if (!isBoundedString(deviceName, 64)) return fail('deviceName 非法');
      return ok({ type, bindingToken, bindingId, deviceId, deviceName });
    }

    case 'state.update': {
      const stateResult = validatePlaybackState(raw['state']);
      if (!stateResult.ok) return stateResult;
      return ok({ type, state: stateResult.value });
    }

    case 'queue.preview': {
      const { queueToken, index, deadline, epoch } = raw;
      if (!isVersionToken(queueToken) || !isPreviewIndex(index) || !isSafeInt(deadline) || deadline <= 0 ||
          (epoch !== undefined && (!isSafeInt(epoch) || epoch < 1)) ||
          Object.keys(raw).some(key => !['type', 'queueToken', 'index', 'deadline', 'epoch'].includes(key)))
        return fail('队列预定位转发非法');
      return ok({ type, queueToken, index, deadline, ...(epoch !== undefined ? { epoch } : {}) });
    }

    case 'command.relay': {
      const commandResult = validateCommand(raw['command']);
      if (!commandResult.ok) return commandResult;
      return ok({ type, command: commandResult.value });
    }

    case 'command.dispatched': {
      const commandId = raw['commandId'];
      if (!isNonEmptyBoundedString(commandId, 64)) return fail('commandId 非法');
      return ok({ type, commandId });
    }

    case 'state.request':
      return ok({ type });

    case 'command.result': {
      const resultResult = validateCommandResult(raw['result']);
      if (!resultResult.ok) return resultResult;
      return ok({ type, result: resultResult.value });
    }

    case 'command.timing': {
      const rawTiming = raw['timing'];
      if (!isRecord(rawTiming)) return fail('timing 必须为对象');

      const { commandId, relayMs, resultMs, stateMs, execMs, changeMs } = rawTiming;
      if (!isNonEmptyBoundedString(commandId, 64)) return fail('timing.commandId 非法');

      const isDuration = (v: unknown): v is number =>
        isSafeInt(v) && v >= 0 && v <= 60_000;
      const isOptionalDuration = (v: unknown): v is number | null => v === null || isDuration(v);

      if (!isDuration(relayMs)) return fail('timing.relayMs 非法');
      if (!isDuration(resultMs)) return fail('timing.resultMs 非法');
      if (!isOptionalDuration(stateMs)) return fail('timing.stateMs 非法');
      if (!isOptionalDuration(execMs)) return fail('timing.execMs 非法');
      if (!isOptionalDuration(changeMs)) return fail('timing.changeMs 非法');

      return ok({
        type,
        timing: {
          commandId,
          relayMs,
          resultMs,
          stateMs: stateMs ?? null,
          execMs: execMs ?? null,
          changeMs: changeMs ?? null,
        },
      });
    }

    case 'presence.update': {
      const deviceId = raw['deviceId'];
      const online = raw['online'];
      if (!isNonEmptyBoundedString(deviceId, 64)) return fail('deviceId 非法');
      if (typeof online !== 'boolean') return fail('online 非法');
      return ok({ type, deviceId, online });
    }

    case 'revoked': {
      const reason = raw['reason'];
      if (!isBoundedString(reason)) return fail('reason 非法');
      return ok({ type, reason });
    }

    case 'bindings.list': {
      const bindings = raw['bindings'];
      if (!Array.isArray(bindings)) return fail('bindings 必须为数组');
      // 限制条目数，避免超大响应
      if (bindings.length > 100) return fail('bindings 条目过多');

      const result: BindingInfo[] = [];
      for (const item of bindings) {
        if (!isRecord(item)) return fail('bindings 条目必须为对象');
        const { bindingId, clientName, boundAt, lastSeenAt, connected } = item;
        if (!isNonEmptyBoundedString(bindingId, 64)) return fail('bindingId 非法');
        if (!isBoundedString(clientName, 64)) return fail('clientName 非法');
        if (!isSafeInt(boundAt)) return fail('boundAt 非法');
        if (lastSeenAt !== null && !isSafeInt(lastSeenAt)) return fail('lastSeenAt 非法');
        if (typeof connected !== 'boolean') return fail('connected 非法');
        result.push({ bindingId, clientName, boundAt, lastSeenAt: lastSeenAt ?? null, connected });
      }
      return ok({ type, bindings: result });
    }

    case 'ping': {
      const ts = raw['ts'];
      if (!isSafeInt(ts)) return fail('ping.ts 非法');
      return ok({ type, ts });
    }

    case 'error': {
      const code = raw['code'];
      const message = raw['message'];
      const fatal = raw['fatal'];
      if (typeof code !== 'string' || !ERROR_CODES.has(code)) return fail('error.code 非法');
      if (!isBoundedString(message)) return fail('error.message 非法');
      if (typeof fatal !== 'boolean') return fail('error.fatal 非法');
      return ok({ type, code: code as ErrorCode, message, fatal });
    }

    default:
      return fail(`未知消息类型: ${type}`);
  }
}
