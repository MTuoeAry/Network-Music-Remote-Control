/**
 * HTTP 接口测试：健康检查。
 *
 * 背景：桌面端连的是 127.0.0.1，隧道断开时它仍显示「已连接」，
 * 用户看不出手机为什么打不开。桌面端需要从本机 /api/health 拿到公网地址，
 * 再自己探测公网入口是否可达，因此该字段必须稳定返回。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { startServer } from '../src/index.js';

describe('健康检查', () => {
  it('返回公网入口地址，供桌面端探测手机入口', async () => {
    const started = await startServer({
      port: 0,
      host: '127.0.0.1',
      dbPath: ':memory:',
      publicBaseUrl: 'https://music.example.test',
      registrationToken: null,
      coverCacheSize: 10,
      webRoot: null,
    });

    try {
      const res = await fetch(`http://127.0.0.1:${started.port}/api/health`);
      assert.equal(res.status, 200);

      const body = (await res.json()) as { ok?: boolean; publicBaseUrl?: string };
      assert.equal(body.ok, true);
      assert.equal(body.publicBaseUrl, 'https://music.example.test');
    } finally {
      await started.close();
    }
  });
});
