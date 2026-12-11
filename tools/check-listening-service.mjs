import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { startServer } from '../apps/server/dist/index.js';

const server = await startServer({ port: 0, host: '127.0.0.1', dbPath: ':memory:', publicBaseUrl: 'http://localhost',
  registrationToken: null, coverCacheSize: 1, webRoot: null });
server.store.createDevice('dev_listening', 'Listening fixture', 'listening-desktop-fixture', Date.now());
server.store.createBinding('bnd_listening', 'dev_listening', 'listening-mobile-fixture', 'Fixture mobile', Date.now());
try {
  const binary = resolve('tests/desktop/bin/Release/net10.0-windows10.0.19041.0/win-x64/Nmrc.Desktop.Checks.exe');
  await new Promise((done, reject) => {
    const child = spawn(binary, ['--listening-service', `ws://127.0.0.1:${server.port}/ws`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', data => { output += data; process.stdout.write(data); });
    child.stderr.on('data', data => { output += data; process.stderr.write(data); });
    const timeout = setTimeout(() => { child.kill(); reject(new Error('listening service check timed out')); }, 30_000);
    child.once('error', reject);
    child.once('close', code => { clearTimeout(timeout); code === 0 ? done() : reject(new Error(`listening fixture exit ${code}: ${output}`)); });
  });
  assert.equal(server.store.getBinding('bnd_listening').revokedAt, null);
} finally { await server.close(); }
