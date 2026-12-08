/**
 * 绑定凭证 Cookie 备份接口测试。
 *
 * 覆盖 POST /api/binding/persist：
 * - 未带令牌 / 无效令牌 / 已撤销绑定 → 401
 * - 有效绑定 → 204，并写入 nmrc_binding 与 nmrc_device 两个 Cookie
 *
 * 背景：移动端凭证原本只存在 localStorage，iOS 主屏幕独立窗口的存储被回收后
 * 会掉回绑定页。服务端写 Cookie 作为第二份凭证来源（见 src/index.ts 注释）。
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { startServer, type StartedServer } from '../src/index.js';

describe('POST /api/binding/persist', () => {
  let started: StartedServer;
  let base: string;

  const DEVICE_ID = 'dev_test';
  const DEVICE_TOKEN = 'device-token-test';
  const VALID_TOKEN = 'binding-token-valid';
  const REVOKED_TOKEN = 'binding-token-revoked';

  before(async () => {
    started = await startServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      // 对外是 https：Cookie 必须带 Secure
      publicBaseUrl: 'https://music.example.com',
      registrationToken: null,
      coverCacheSize: 10,
      webRoot: fileURLToPath(new URL('../../../web/public/', import.meta.url)),
    });
    base = `http://127.0.0.1:${started.port}`;

    const now = Date.now();
    started.store.createDevice(DEVICE_ID, '书房电脑', DEVICE_TOKEN, now);
    started.store.createBinding('bnd_valid', DEVICE_ID, VALID_TOKEN, 'iPhone', now);
    started.store.createBinding('bnd_revoked', DEVICE_ID, REVOKED_TOKEN, 'iPhone', now);
    started.store.revokeBinding('bnd_revoked', DEVICE_ID, now);
  });

  after(async () => {
    await started.close();
  });

  it('未带令牌时返回 401', async () => {
    const res = await fetch(`${base}/api/binding/persist`, { method: 'POST' });
    assert.equal(res.status, 401);
  });

  it('无效令牌返回 401', async () => {
    const res = await fetch(`${base}/api/binding/persist`, {
      method: 'POST',
      headers: { Authorization: 'Bearer not-a-real-token' },
    });
    assert.equal(res.status, 401);
  });

  it('已撤销的绑定返回 401', async () => {
    const res = await fetch(`${base}/api/binding/persist`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${REVOKED_TOKEN}` },
    });
    assert.equal(res.status, 401);
  });

  it('有效绑定返回 204 并写入两个 Cookie', async () => {
    const res = await fetch(`${base}/api/binding/persist`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    assert.equal(res.status, 204);

    const cookies = res.headers.getSetCookie();
    const bindingCookie = cookies.find((c) => c.startsWith('nmrc_binding='));
    const deviceCookie = cookies.find((c) => c.startsWith('nmrc_device='));

    assert.ok(bindingCookie, '应写入 nmrc_binding');
    assert.ok(deviceCookie, '应写入 nmrc_device');

    assert.ok(bindingCookie.includes(`nmrc_binding=${VALID_TOKEN}`));
    assert.ok(bindingCookie.includes('Max-Age=31536000'));
    assert.ok(bindingCookie.includes('SameSite=Lax'));
    assert.ok(bindingCookie.includes('Secure'), '对外为 https 时必须带 Secure');
    assert.ok(deviceCookie.includes(encodeURIComponent('书房电脑')));
  });

  it('安装信息只为有效授权生成个人入口，禁止缓存', async () => {
    const res = await fetch(`${base}/manifest.webmanifest`, {
      headers: { Cookie: `nmrc_binding=${VALID_TOKEN}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('vary'), 'Cookie');
    const manifest = await res.json() as { id: string; start_url: string };
    assert.equal(manifest.id, '/');
    assert.equal(manifest.start_url, `/#access=${VALID_TOKEN}`);
  });

  it('未绑定、撤销或损坏的 Cookie 不得到个人入口', async () => {
    for (const cookie of ['', `nmrc_binding=${REVOKED_TOKEN}`, 'nmrc_binding=%E0%A4%A']) {
      const res = await fetch(`${base}/manifest.webmanifest`, { headers: { Cookie: cookie } });
      assert.equal(res.status, 200);
      const manifest = await res.json() as { start_url: string };
      assert.equal(manifest.start_url, '/');
    }
  });
});
