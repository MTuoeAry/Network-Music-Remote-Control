import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Exercise the real limiter with explicit times, without waiting twenty minutes.
const bundle = await build({
  entryPoints: ['src/store.ts'], bundle: true, write: false, format: 'esm', platform: 'node',
});
const { CloudStore } = await import('data:text/javascript;base64,' +
  Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('early retries do not postpone the next network enrollment or grant an extra one', () => {
  // Only the row read/write is substituted. HTTP and SQLite are covered in relay.test.mjs.
  let row = null;
  const store = Object.create(CloudStore.prototype);
  store.first = () => row;
  store.sql = { exec(_sql, _key, tokens, updated_at) { row = { tokens, updated_at }; } };
  const request = (seconds) => store.allow('enroll:ip:test', 3 / 3600, 3, seconds * 1000);
  assert.deepEqual([request(0), request(0), request(0), request(0)], [true, true, true, false]);
  assert.equal(request(600), false);
  assert.equal(store.takeOrRetryAfter('enroll:ip:test', 3 / 3600, 3, 600_000), 600);
  assert.equal(store.takeOrRetryAfter('enroll:ip:test', 3 / 3600, 3, 1_199_500), 1);
  assert.equal(request(1199), false);
  assert.equal(request(1200), true);
  assert.equal(request(1200), false);
  assert.equal(request(2400), true);
});
