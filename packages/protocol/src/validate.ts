/**
 * 客户端消息的运行时校验。
 *
 * 服务端不信任任何客户端输入：所有消息必须先通过本模块校验，
 * 未通过的一律拒绝，不做「尽力解析」。
 */

import {
  COMMAND_NAMES,
  PROTOCOL_VERSION,
  type Capabilities,
  type ClientMessage,
  type Command,
  type CommandName,
  type CommandResult,
  type PlaybackState,
  type PlaybackStatus,
  type PlayerInfo,
  type Track,
} from './types.js';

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

export function validateCommand(raw: unknown): ValidationResult<Command> {
  if (!isRecord(raw)) return fail('command 必须为对象');

  const { commandId, name, volume, issuedAt } = raw;

  if (!isNonEmptyString(commandId) || commandId.length > 64) {
    return fail('commandId 缺失或超长');
  }
  if (!isCommandName(name)) {
    return fail(`未知指令名: ${String(name)}`);
  }
  if (!isSafeInt(issuedAt) || issuedAt <= 0) {
    return fail('issuedAt 必须为正整数时间戳');
  }

  // 指令名白名单之外的参数一律忽略，仅 setVolume 接受 volume
  if (name === 'setVolume') {
    if (!isSafeInt(volume) || volume < 0 || volume > 100) {
      return fail('setVolume 的 volume 必须为 0-100 的整数');
    }
    return ok({ commandId, name, volume, issuedAt });
  }

  if (volume !== undefined) {
    return fail(`${name} 指令不接受 volume 参数`);
  }
  return ok({ commandId, name, issuedAt });
}

// ---------------------------------------------------------------------------
// 播放状态校验
// ---------------------------------------------------------------------------

const STATUS_SET = new Set<string>(['playing', 'paused', 'idle']);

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

  const keys: (keyof Capabilities)[] = [
    'playPause',
    'previous',
    'next',
    'seek',
    'playMode',
    'playerVolume',
    'cover',
    'metadata',
    'album',
  ];

  const result = {} as Capabilities;
  for (const key of keys) {
    const v = raw[key];
    if (typeof v !== 'boolean') return fail(`capabilities.${String(key)} 必须为布尔值`);
    result[key] = v;
  }
  return ok(result);
}

export function validatePlaybackState(raw: unknown): ValidationResult<PlaybackState> {
  if (!isRecord(raw)) return fail('state 必须为对象');

  const { status, player, track, volume, muted, position, duration, capabilities, updatedAt, seq } =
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

  if (!isSafeInt(updatedAt) || updatedAt <= 0) return fail('state.updatedAt 非法');
  if (!isSafeInt(seq) || seq < 0) return fail('state.seq 非法');

  return ok({
    status: status as PlaybackStatus,
    player: playerResult.value,
    track: trackResult.value,
    volume,
    muted,
    position: position ?? null,
    duration: duration ?? null,
    capabilities: capResult.value,
    updatedAt,
    seq,
  });
}

export function validateCommandResult(raw: unknown): ValidationResult<CommandResult> {
  if (!isRecord(raw)) return fail('result 必须为对象');

  const { commandId, ok: okFlag, error, executedAt } = raw;
  if (!isNonEmptyString(commandId) || commandId.length > 64) return fail('result.commandId 非法');
  if (typeof okFlag !== 'boolean') return fail('result.ok 必须为布尔值');
  if (error !== undefined && !isBoundedString(error)) return fail('result.error 非法');
  if (!isSafeInt(executedAt) || executedAt <= 0) return fail('result.executedAt 非法');

  const result: CommandResult = { commandId, ok: okFlag, executedAt };
  if (error !== undefined) result.error = error;
  return ok(result);
}

// ---------------------------------------------------------------------------
// 顶层消息校验
// ---------------------------------------------------------------------------

/** 解析并校验客户端消息的 JSON 文本。 */
export function parseClientMessage(text: string): ValidationResult<ClientMessage> {
  if (text.length > 64 * 1024) return fail('消息过大');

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

    case 'desktop.revoke': {
      const bindingId = raw['bindingId'];
      if (!isNonEmptyBoundedString(bindingId, 64)) return fail('bindingId 缺失、为空或超长');
      return ok({ type, bindingId });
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

    case 'mobile.command': {
      const commandResult = validateCommand(raw['command']);
      if (!commandResult.ok) return commandResult;
      return ok({ type, command: commandResult.value });
    }

    case 'mobile.unbind':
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
