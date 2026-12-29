/**
 * 协议校验单元测试。
 * 重点覆盖安全边界：未知指令、参数越界、凭证与状态字段缺失。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { PROTOCOL_VERSION } from '../src/types.js';
import {
  parseClientMessage,
  parseServerMessage,
  queueRequestError,
  allowQueuePreview,
  validateCommand,
  validateCommandResult,
  validatePlaybackState,
} from '../src/validate.js';

const validState = {
  status: 'playing',
  player: { id: 'cloudmusic', name: '网易云音乐' },
  track: { title: '这个冬天不太冷', artist: '夏璃夜', album: null, coverId: null },
  volume: 50,
  muted: false,
  position: null,
  duration: null,
  capabilities: {
    playPause: true,
    previous: true,
    next: true,
    seek: false,
    playMode: false,
    playerVolume: false,
    cover: true,
    metadata: true,
    album: false,
  },
  updatedAt: 1_700_000_000_000,
  seq: 1,
};

describe('网易云播放队列', () => {
  const token = '0123456789abcdef0123456789abcdef';
  const queue = { token, currentId: '9007199254740993123', currentIndex: 30, total: 31, canPlay: true };
  const get = { commandId: 'read', name: 'getQueue', issuedAt: 1, queueToken: token, queueOffset: 30 };
  const play = { commandId: 'play', name: 'playQueueItem', issuedAt: 1, queueToken: token, queueItemId: queue.currentId };
  const insert = { ...play, commandId: 'insert', name: 'insertQueueItem' } as const;
  const item = { id: queue.currentId, title: '曲目', artist: '歌手', album: '专辑', duration: 128.125 };
  const page = { token, offset: 30, total: 31, items: [item] };
  const result = { commandId: get.commandId, ok: true, executedAt: 2, queue: page };
  const badIds = [undefined, null, '0', '-2', '01', 1, '1.1', '１', '1'.repeat(20)];
  const badTokens = [undefined, null, token.toUpperCase(), token.slice(1), 'x'.repeat(32)];

  it('快照只保留摘要，兼容无队列的旧桌面端，拒绝其他播放器及越界索引', () => {
    for (const value of [undefined, null, { ...queue, canPlay: false }, queue,
      { ...queue, canPreview: true }, { ...queue, canPreview: false }, { ...queue, canInsert: true }, { ...queue, canInsert: false }]) {
      const checked = validatePlaybackState({ ...validState, queue: value && { ...value, items: [item] } });
      assert.ok(checked.ok);
      assert.deepEqual(checked.value.queue, value);
    }
    for (const patch of [{ currentIndex: undefined }, { currentIndex: -1 }, { currentIndex: 31 },
      { currentIndex: 1.5 }, { total: 0 }, { total: 10_001 }, { canPlay: 'true' },
      { canPreview: 1 }, { canPreview: null }, { canInsert: 1 }, { canInsert: 'true' }, { canInsert: null },
      ...badIds.map(currentId => ({ currentId })), ...badTokens.map(token => ({ token }))])
      assert.equal(validatePlaybackState({ ...validState, queue: { ...queue, ...patch } }).ok, false);
    for (const patch of [{ player: { id: 'another', name: '播放器' } }, { track: null }, { status: 'idle' }])
      assert.equal(validatePlaybackState({ ...validState, ...patch, queue }).ok, false);
  });

  it('预定位只接受版本和可见序号，可丢弃，不能夹带播放或插播', () => {
    const hint = { type: 'mobile.queue.preview', queueToken: token, index: 30, issuedAt: 5000 } as const;
    const relay = { type: 'queue.preview', queueToken: token, index: 30, deadline: 7500, epoch: 1 };
    for (const index of [0, 30, 9999, null]) {
      assert.deepEqual(parseClientMessage(JSON.stringify({ ...hint, index })), { ok: true, value: { ...hint, index } });
      assert.deepEqual(parseServerMessage(JSON.stringify({ ...relay, index })), { ok: true, value: { ...relay, index } });
    }
    for (const bad of [{ queueItemId: '1' }, { command: insert }, { x: 12 }, { index: '1' },
      { index: undefined }, { index: -1 }, { index: 0.5 }, { index: 10000 }, ...badTokens.map(queueToken => ({ queueToken }))]) {
      assert.equal(parseClientMessage(JSON.stringify({ ...hint, ...bad })).ok, false);
      assert.equal(parseServerMessage(JSON.stringify({ ...relay, ...bad })).ok, false);
    }
    assert.equal(parseClientMessage(JSON.stringify({ ...hint, issuedAt: -1 })).ok, false);
    assert.equal(parseServerMessage(JSON.stringify({ ...relay, epoch: '1' })).ok, false);
    const ready = { ...queue, canPreview: true };
    assert.ok(allowQueuePreview(hint, ready, 5000));
    for (const disabled of [queue, null, { ...ready, canPlay: false }, { ...ready, token: 'b'.repeat(32) }])
      assert.equal(allowQueuePreview(hint, disabled, 5000), false);
    assert.equal(allowQueuePreview(hint, ready, 5000, 4950), false);
    assert.equal(allowQueuePreview(hint, ready, 8001), false);
    assert.equal(allowQueuePreview({ ...hint, index: 31 }, ready, 5000), false);
  });

  it('两端保留版本及精确 ID，拒绝错配、混合参数和非法分页', () => {
    for (const command of [get, { ...get, queueOffset: 0 }, { ...get, queueOffset: 9990 }, play, insert]) {
      const mobile = { type: 'mobile.command', command };
      const relay = { type: 'command.relay', command };
      assert.deepEqual(parseClientMessage(JSON.stringify(mobile)), { ok: true, value: mobile });
      assert.deepEqual(parseServerMessage(JSON.stringify(relay)), { ok: true, value: relay });
      for (const patch of [{ name: 'next' }, { volume: 1 }, { position: 0 }, { songUrl: 'unknown' },
        ...badTokens.map(queueToken => ({ queueToken }))])
        assert.equal(validateCommand({ ...command, ...patch }).ok, false);
    }
    for (const queueOffset of [undefined, null, -30, 1, 3.5, '30', 10020])
      assert.equal(validateCommand({ ...get, queueOffset }).ok, false);
    for (const command of [play, insert]) {
      for (const queueItemId of badIds)
        assert.equal(validateCommand({ ...command, queueItemId }).ok, false);
      assert.equal(validateCommand({ ...command, queueOffset: 0 }).ok, false);
    }
    assert.equal(validateCommand({ ...get, queueItemId: '1' }).ok, false);
  });

  it('插播需独立能力、可点歌、同一版本和不同目标，不影响旧端普通点歌', () => {
    const command = { ...insert, queueItemId: '1' };
    const enabled = { ...queue, canInsert: true };
    assert.equal(queueRequestError(command, enabled, 2), undefined);
    assert.equal(queueRequestError({ ...command, name: 'playQueueItem' }, queue, 2), undefined);
    for (const unavailable of [undefined, queue, { ...queue, canInsert: false },
      { ...enabled, canPlay: false }, { ...enabled, currentId: '1' }, { ...enabled, token: 'b'.repeat(32) }]) {
      const refused = queueRequestError(command, unavailable, 2);
      assert.equal(refused?.commandId, command.commandId);
      assert.equal(refused?.ok, false);
    }
  });

  it('仅成功回执可带完整页，拒绝坏数据及重复 ID', () => {
    assert.deepEqual(validateCommandResult(result), { ok: true, value: result });
    for (const patch of [{ ok: false }, { error: '失败' }, { queue: null }])
      assert.equal(validateCommandResult({ ...result, ...patch }).ok, false);
    for (const patch of [{ offset: 31 }, { offset: 60 }, { offset: 0 }, { total: 10_001 }, { items: [] },
      { total: 32, items: [item, item] }, { total: 61, items: Array.from({ length: 31 }, (_, i) => ({ ...item, id: String(i + 1) })) },
      ...badTokens.map(token => ({ token }))])
      assert.equal(validateCommandResult({ ...result, queue: { ...page, ...patch } }).ok, false);
    for (const patch of [{ title: '' }, { artist: ' ' }, { album: 'A'.repeat(257) }, { duration: NaN },
      { duration: 0 }, { duration: 86401 }, ...badIds.map(id => ({ id }))])
      assert.equal(validateCommandResult({ ...result, queue: { ...page, items: [{ ...item, ...patch }] } }).ok, false);
  });

  it('30 首长中文曲目的 Windows 转义 JSON 可完整通过两端解析', () => {
    const text = '曲'.repeat(256);
    const items = Array.from({ length: 30 }, (_, i) => ({
      ...item, id: String(i + 1), title: text, artist: text, album: text,
    }));
    const full = { ...result, queue: { ...page, offset: 0, items } };
    const desktop = { type: 'desktop.command.result', result: full };
    const mobile = { type: 'command.result', result: full };
    const wire = JSON.stringify(desktop).replaceAll('曲', '\\u66f2');
    assert.ok(wire.length > 64 * 1024 && wire.length < 256 * 1024);
    assert.deepEqual(parseClientMessage(wire), { ok: true, value: desktop });
    assert.deepEqual(parseServerMessage(JSON.stringify(mobile)), { ok: true, value: mobile });
  });
});

describe('播放进度跳转', () => {
  const seekToken = '0123456789abcdef0123456789abcdef';
  const seek = { commandId: 'seek-1', name: 'seek', issuedAt: 1, position: 60, seekToken };
  const invalidTokens = ['', seekToken.slice(1), seekToken + '0', seekToken.toUpperCase(), 'g'.repeat(32), 123];
  const state = { ...validState, capabilities: { ...validState.capabilities, seek: true },
    position: 0, duration: 180.25, seekToken };

  it('手机和桌面消息均保留目标秒数和当前曲目标识', () => {
    for (const position of [0, 45, 86_400]) {
      const command = { ...seek, position };
      const mobile = { type: 'mobile.command', command };
      const relay = { type: 'command.relay', command };
      assert.deepEqual(parseClientMessage(JSON.stringify(mobile)), { ok: true, value: mobile });
      assert.deepEqual(parseServerMessage(JSON.stringify(relay)), { ok: true, value: relay });
    }
  });

  it('拒绝非法目标和混合参数，其他指令不能夹带目标或曲目标识', () => {
    for (const position of [undefined, null, -1, 0.5, 86_401, Infinity, NaN, '42'])
      assert.equal(validateCommand({ ...seek, position }).ok, false);
    for (const token of [undefined, null, ...invalidTokens])
      assert.equal(validateCommand({ ...seek, seekToken: token }).ok, false);
    for (const extra of [{ volume: 0 }, { minutes: 1 }, { repeatMode: 'one' }, { shuffleEnabled: false }])
      assert.equal(validateCommand({ ...seek, ...extra }).ok, false);
    for (const other of [{ name: 'next' }, { name: 'setVolume', volume: 1 }, { name: 'setSleepTimer', minutes: 5 },
      { name: 'setShuffle', shuffleEnabled: false }, { name: 'setRepeatMode', repeatMode: 'off' }])
      for (const extra of [{ position: 0 }, { seekToken }])
        assert.equal(validateCommand({ ...other, ...extra, commandId: 'c', issuedAt: 1 }).ok, false);
  });

  it('兼容缺省和空标识，非空标识要求有效的可跳转时间轴', () => {
    for (const token of [undefined, null, seekToken]) {
      const result = validatePlaybackState({ ...state, seekToken: token });
      assert.ok(result.ok);
      assert.equal(result.value.seekToken, token);
    }
    assert.ok(validatePlaybackState({ ...validState, seekToken: null }).ok);
    for (const token of invalidTokens)
      assert.equal(validatePlaybackState({ ...state, seekToken: token }).ok, false);
    for (const patch of [{ position: null }, { duration: null }, { duration: 0 }, { position: 181 },
      { capabilities: validState.capabilities }])
      assert.equal(validatePlaybackState({ ...state, ...patch }).ok, false);
  });
});

describe('互斥播放模式', () => {
  it('要求完整状态，随机与循环不能同时开启', () => {
    const capabilities = { ...validState.capabilities, playMode: true, repeatMode: true,
      shuffle: true, exclusivePlayMode: true };
    const state = { ...validState, capabilities, repeatMode: 'off', shuffleEnabled: true };
    const result = validatePlaybackState(state);
    assert.ok(result.ok && result.value.capabilities.exclusivePlayMode);
    for (const repeatMode of ['all', 'one', 'off'])
      assert.ok(validatePlaybackState({ ...state, repeatMode, shuffleEnabled: false }).ok);
    for (const patch of [{ repeatMode: 'one' }, { repeatMode: 'all' }, { repeatMode: null },
      { shuffleEnabled: null }, { capabilities: { ...capabilities, shuffle: false } },
      { capabilities: { ...capabilities, exclusivePlayMode: 'yes' } }])
      assert.equal(validatePlaybackState({ ...state, ...patch }).ok, false);
    assert.ok(validatePlaybackState({ ...state, repeatMode: 'all',
      capabilities: { ...capabilities, exclusivePlayMode: false } }).ok);
  });
});

describe('应用独立音量', () => {
  it('指令仅接受 0–100 的整数，不能夹带其他操作', () => {
    const cmd = { name: 'setPlayerVolume', commandId: 'app', issuedAt: 1 };
    for (const volume of [0, 68, 100]) {
      const result = validateCommand({ ...cmd, volume });
      assert.ok(result.ok);
      assert.deepEqual(result.value, { ...cmd, volume });
    }
    for (const volume of [undefined, -1, 101, 0.5, '1', null])
      assert.equal(validateCommand({ ...cmd, volume }).ok, false);
    for (const extra of [{ minutes: 5 }, { repeatMode: 'one' }, { shuffleEnabled: true }])
      assert.equal(validateCommand({ ...cmd, volume: 1, ...extra }).ok, false);
  });
  it('兼容旧快照，区分系统音量和应用音量，拒绝能力或来源不符的读数', () => {
    assert.ok(validatePlaybackState(validState).ok);
    const state = { ...validState, capabilities: { ...validState.capabilities, playerVolume: true },
      playerVolume: 0, playerMuted: false };
    const parsed = validatePlaybackState(state);
    assert.ok(parsed.ok);
    assert.equal(parsed.value.playerVolume, 0);
    assert.equal(parsed.value.playerMuted, false);
    assert.equal(parsed.value.volume, 50);
    for (const patch of [{ playerVolume: 101 }, { playerVolume: -1 }, { playerVolume: 1.5 },
      { playerMuted: 1 }, { playerVolume: null }, { player: null }, { capabilities: validState.capabilities }])
      assert.equal(validatePlaybackState({ ...state, ...patch }).ok, false);
  });
});

describe('validateCommand', () => {
  it('延长定时保持白名单和整数时长边界', () => {
    for (const minutes of [1, 10, 180]) {
      const result = validateCommand({ commandId: 'extend', name: 'extendSleepTimer', minutes, issuedAt: 1 });
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.value.minutes, minutes);
    }
    for (const minutes of [undefined, 0, -10, 181, 1.5, '10'])
      assert.equal(validateCommand({ commandId: 'extend', name: 'extendSleepTimer', minutes, issuedAt: 1 }).ok, false);
    assert.equal(validateCommand({ commandId: 'extend', name: 'extendSleepTimer', minutes: 10, volume: 2, issuedAt: 1 }).ok, false);
  });
  it('仅接受明确的循环/随机目标状态及匹配的参数', () => {
    for (const repeatMode of ['off', 'one', 'all']) {
      const command = { commandId: 'mode', name: 'setRepeatMode', repeatMode, issuedAt: 1 };
      assert.deepEqual(validateCommand(command), { ok: true, value: command });
    }
    for (const shuffleEnabled of [true, false]) {
      const command = { commandId: 'mode', name: 'setShuffle', shuffleEnabled, issuedAt: 1 };
      assert.deepEqual(validateCommand(command), { ok: true, value: command });
    }
    for (const repeatMode of [undefined, null, true, 'track', 'shell']) {
      assert.equal(validateCommand({ commandId: 'bad', name: 'setRepeatMode', repeatMode, issuedAt: 1 }).ok, false);
    }
    for (const shuffleEnabled of [undefined, null, 1, 'true']) {
      assert.equal(validateCommand({ commandId: 'bad', name: 'setShuffle', shuffleEnabled, issuedAt: 1 }).ok, false);
    }
    assert.equal(validateCommand({ commandId: 'bad', name: 'next', repeatMode: 'one', issuedAt: 1 }).ok, false);
    assert.equal(validateCommand({ commandId: 'bad', name: 'setRepeatMode', repeatMode: 'one', volume: 2, issuedAt: 1 }).ok, false);
  });
  it('接受合法指令', () => {
    const r = validateCommand({ commandId: 'c1', name: 'playPause', issuedAt: 1 });
    assert.equal(r.ok, true);
  });

  it('接受 setVolume 并保留 volume', () => {
    const r = validateCommand({ commandId: 'c2', name: 'setVolume', volume: 42, issuedAt: 1 });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.value.volume, 42);
  });

  it('拒绝未知指令名', () => {
    const r = validateCommand({ commandId: 'c3', name: 'shutdown', issuedAt: 1 });
    assert.equal(r.ok, false);
  });

  it('拒绝任意命令执行类指令', () => {
    for (const name of ['exec', 'run', 'eval', 'shell']) {
      const r = validateCommand({ commandId: 'x', name, issuedAt: 1 });
      assert.equal(r.ok, false, `${name} 应被拒绝`);
    }
  });

  it('拒绝 volume 越界', () => {
    for (const volume of [-1, 101, 1.5, Number.NaN, '50']) {
      const r = validateCommand({ commandId: 'c', name: 'setVolume', volume, issuedAt: 1 });
      assert.equal(r.ok, false, `volume=${String(volume)} 应被拒绝`);
    }
  });

  it('拒绝 setVolume 缺失 volume', () => {
    const r = validateCommand({ commandId: 'c', name: 'setVolume', issuedAt: 1 });
    assert.equal(r.ok, false);
  });

  it('拒绝非 setVolume 指令携带 volume', () => {
    const r = validateCommand({ commandId: 'c', name: 'next', volume: 10, issuedAt: 1 });
    assert.equal(r.ok, false);
  });

  it('拒绝缺失 commandId 或 issuedAt', () => {
    assert.equal(validateCommand({ name: 'next', issuedAt: 1 }).ok, false);
    assert.equal(validateCommand({ commandId: 'c', name: 'next' }).ok, false);
  });

  it('拒绝非正整数时间戳', () => {
    for (const issuedAt of [0, -1, 1.5, '1']) {
      const r = validateCommand({ commandId: 'c', name: 'next', issuedAt });
      assert.equal(r.ok, false);
    }
  });
});

describe('validatePlaybackState', () => {
  it('兼容旧定时状态并保留新客户端的延长能力标志', () => {
    assert.equal(validatePlaybackState(validState).ok, true);
    for (const enabled of [true, false]) {
      const result = validatePlaybackState({ ...validState, sleepTimerCanExtend: enabled });
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.value.sleepTimerCanExtend, enabled);
    }
    assert.equal(validatePlaybackState({ ...validState, sleepTimerCanExtend: 'true' }).ok, false);
  });
  it('兼容旧状态并保留真实模式，拒绝未知模式或非法能力声明', () => {
    assert.equal(validatePlaybackState(validState).ok, true);
    const state = { ...validState, repeatMode: 'one', shuffleEnabled: false,
      capabilities: { ...validState.capabilities, repeatMode: true, shuffle: true } };
    const result = validatePlaybackState(state);
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.value.repeatMode, 'one');
      assert.equal(result.value.shuffleEnabled, false);
      assert.equal(result.value.capabilities.repeatMode, true);
    }
    assert.equal(validatePlaybackState({ ...state, repeatMode: 'invalid' }).ok, false);
    assert.equal(validatePlaybackState({ ...state, shuffleEnabled: 'false' }).ok, false);
    assert.equal(validatePlaybackState({ ...state, capabilities: { ...state.capabilities, repeatMode: 'true' } }).ok, false);
  });
  it('接受合法状态', () => {
    const r = validatePlaybackState(validState);
    assert.equal(r.ok, true);
  });

  it('接受 idle 与 null 曲目', () => {
    const r = validatePlaybackState({
      ...validState,
      status: 'idle',
      player: null,
      track: null,
    });
    assert.equal(r.ok, true);
  });

  it('拒绝非法 status', () => {
    const r = validatePlaybackState({ ...validState, status: 'buffering' });
    assert.equal(r.ok, false);
  });

  it('拒绝 capabilities 缺失字段', () => {
    const caps = { ...validState.capabilities } as Record<string, unknown>;
    delete caps['seek'];
    const r = validatePlaybackState({ ...validState, capabilities: caps });
    assert.equal(r.ok, false);
  });

  it('拒绝 capabilities 非布尔值', () => {
    const r = validatePlaybackState({
      ...validState,
      capabilities: { ...validState.capabilities, seek: 'yes' },
    });
    assert.equal(r.ok, false);
  });

  it('拒绝 volume 越界', () => {
    for (const volume of [-1, 101, 50.5]) {
      const r = validatePlaybackState({ ...validState, volume });
      assert.equal(r.ok, false);
    }
  });

  it('拒绝超长字符串', () => {
    const r = validatePlaybackState({
      ...validState,
      track: { ...validState.track, title: 'x'.repeat(600) },
    });
    assert.equal(r.ok, false);
  });

  it('拒绝负数进度', () => {
    const r = validatePlaybackState({ ...validState, position: -1 });
    assert.equal(r.ok, false);
  });
});

describe('validateCommandResult', () => {
  it('接受成功结果', () => {
    const r = validateCommandResult({ commandId: 'c1', ok: true, executedAt: 1 });
    assert.equal(r.ok, true);
  });

  it('接受 error 为 null 的成功结果（回归：曾导致指令结果无法回传）', () => {
    const r = validateCommandResult({ commandId: 'c1', ok: true, error: null, executedAt: 1 });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.value.error, undefined);
  });

  it('接受带错误信息的失败结果', () => {
    const r = validateCommandResult({
      commandId: 'c1',
      ok: false,
      error: '执行失败',
      executedAt: 1,
    });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.value.error, '执行失败');
  });

  it('拒绝 error 为非字符串非 null 的值', () => {
    for (const error of [123, true, {}, []]) {
      const r = validateCommandResult({ commandId: 'c1', ok: true, error, executedAt: 1 });
      assert.equal(r.ok, false, `error=${JSON.stringify(error)} 应被拒绝`);
    }
  });

  it('拒绝缺失 commandId 或非法 executedAt', () => {
    assert.equal(validateCommandResult({ ok: true, executedAt: 1 }).ok, false);
    assert.equal(validateCommandResult({ commandId: 'c', ok: true }).ok, false);
    assert.equal(validateCommandResult({ commandId: 'c', ok: true, executedAt: 0 }).ok, false);
  });

  it('拒绝 ok 非布尔值', () => {
    assert.equal(validateCommandResult({ commandId: 'c', ok: 'yes', executedAt: 1 }).ok, false);
  });
});

describe('parseClientMessage', () => {  it('解析合法桌面握手', () => {
    const r = parseClientMessage(
      JSON.stringify({
        type: 'desktop.hello',
        protocolVersion: PROTOCOL_VERSION,
        deviceId: 'dev-1',
        deviceToken: 'token',
        clientVersion: '0.1.0',
        deviceName: 'MyPC',
      }),
    );
    assert.equal(r.ok, true);
  });

  it('拒绝协议版本不匹配', () => {
    const r = parseClientMessage(
      JSON.stringify({
        type: 'desktop.hello',
        protocolVersion: 999,
        deviceId: 'dev-1',
        deviceToken: 'token',
        clientVersion: '0.1.0',
        deviceName: 'MyPC',
      }),
    );
    assert.equal(r.ok, false);
  });

  it('拒绝非法 JSON', () => {
    assert.equal(parseClientMessage('{not json').ok, false);
  });

  it('拒绝非对象消息', () => {
    assert.equal(parseClientMessage('"hello"').ok, false);
    assert.equal(parseClientMessage('[1,2]').ok, false);
  });

  it('拒绝未知类型', () => {
    assert.equal(parseClientMessage(JSON.stringify({ type: 'admin.exec' })).ok, false);
  });

  it('拒绝缺失 type', () => {
    assert.equal(parseClientMessage(JSON.stringify({ foo: 1 })).ok, false);
  });

  it('拒绝超大消息', () => {
    const big = JSON.stringify({ type: 'desktop.pair.request', pad: 'x'.repeat(100_000) });
    assert.equal(parseClientMessage(big).ok, false);
  });

  it('拒绝非法移动端绑定请求', () => {
    const r = parseClientMessage(
      JSON.stringify({
        type: 'mobile.bind',
        protocolVersion: PROTOCOL_VERSION,
        pairingCode: '',
        clientName: 'iPhone',
      }),
    );
    assert.equal(r.ok, false);
  });

  it('拒绝空凭证与空 ID（回归：早期版本曾放行空字符串）', () => {
    const cases = [
      {
        type: 'desktop.hello',
        protocolVersion: PROTOCOL_VERSION,
        deviceId: '',
        deviceToken: 't',
        clientVersion: '1',
        deviceName: 'PC',
      },
      {
        type: 'desktop.hello',
        protocolVersion: PROTOCOL_VERSION,
        deviceId: 'd',
        deviceToken: '',
        clientVersion: '1',
        deviceName: 'PC',
      },
      { type: 'desktop.revoke', bindingId: '' },
      { type: 'mobile.hello', protocolVersion: PROTOCOL_VERSION, bindingToken: '' },
      {
        type: 'mobile.bind',
        protocolVersion: PROTOCOL_VERSION,
        pairingCode: 'code',
        clientName: '',
      },
    ];
    for (const msg of cases) {
      const r = parseClientMessage(JSON.stringify(msg));
      assert.equal(r.ok, false, `${msg.type} 的空字段应被拒绝`);
    }
  });

  it('拒绝空曲目标题与空播放器 ID', () => {
    const emptyTitle = validatePlaybackState({
      ...validState,
      track: { ...validState.track, title: '' },
    });
    assert.equal(emptyTitle.ok, false);

    const emptyPlayerId = validatePlaybackState({
      ...validState,
      player: { id: '', name: '网易云音乐' },
    });
    assert.equal(emptyPlayerId.ok, false);
  });

  it('接受合法移动端指令', () => {
    const r = parseClientMessage(
      JSON.stringify({
        type: 'mobile.command',
        command: { commandId: 'c1', name: 'next', issuedAt: 1 },
      }),
    );
    assert.equal(r.ok, true);
  });

  it('拒绝移动端指令中的非法参数', () => {
    const r = parseClientMessage(
      JSON.stringify({
        type: 'mobile.command',
        command: { commandId: 'c1', name: 'setVolume', volume: 999, issuedAt: 1 },
      }),
    );
    assert.equal(r.ok, false);
  });

  it('接受 pong', () => {
    assert.equal(parseClientMessage(JSON.stringify({ type: 'pong', ts: 123 })).ok, true);
  });

  it('接受 160 KiB 高清封面，保留普通消息 64 KiB 和整体 256 KiB 上限', () => {
    const cover = { type: 'desktop.cover', coverId: 'hd-cover', mimeType: 'image/jpeg', data: Buffer.alloc(160 * 1024).toString('base64') };
    assert.equal(parseClientMessage(JSON.stringify(cover)).ok, true);
    assert.equal(parseClientMessage(JSON.stringify({ ...cover, data: Buffer.alloc(160 * 1024 + 3).toString('base64') })).ok, false);
    assert.equal(parseClientMessage(JSON.stringify({ type: 'pong', ts: 1, extra: 'a'.repeat(64 * 1024) })).ok, false);
    assert.equal(parseClientMessage(JSON.stringify({ ...cover, extra: 'a'.repeat(256 * 1024) })).ok, false);
  });
});
