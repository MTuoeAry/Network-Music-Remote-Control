import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Store } from './store.js';
import { hashToken, safeEqualHex } from './security/tokens.js';

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
interface Release { version: string; sha256: string; sizeBytes: number }

export function serveDesktopUpdate(req: IncomingMessage, res: ServerResponse, url: URL, store: Store, root: string | null): boolean {
  if (!['/api/desktop/update', '/api/desktop/update/download'].includes(url.pathname)) return false;
  const json = (status: number, body: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  if (req.method !== 'GET') { json(405, { error: 'METHOD_NOT_ALLOWED' }); return true; }
  const deviceId = req.headers['x-nmrc-device-id'];
  const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
  const expected = typeof deviceId === 'string' ? store.getDeviceTokenHash(deviceId) : null;
  if (!expected || !token || !safeEqualHex(expected, hashToken(token))) {
    json(401, { error: 'UNAUTHORIZED' }); return true;
  }
  if (!root) { json(404, { error: 'UPDATE_NOT_AVAILABLE' }); return true; }
  try {
    const requestedVersion = url.searchParams.get('version');
    const download = url.pathname.endsWith('/download');
    if (download && (!requestedVersion || !VERSION.test(requestedVersion))) {
      json(400, { error: 'INVALID_VERSION' }); return true;
    }
    const metadataPath = join(root, download ? `${requestedVersion}.json` : 'latest.json');
    if (!existsSync(metadataPath)) { json(404, { error: 'UPDATE_NOT_AVAILABLE' }); return true; }
    if (statSync(metadataPath).size > 4096) throw new Error('Invalid metadata');
    const release = JSON.parse(readFileSync(metadataPath, 'utf8')) as Release;
    if (!VERSION.test(release.version) || !/^[a-fA-F0-9]{64}$/.test(release.sha256)
      || !Number.isSafeInteger(release.sizeBytes) || release.sizeBytes <= 0 || release.sizeBytes > 512 * 1024 * 1024
      || (download && release.version !== requestedVersion)) throw new Error('Invalid metadata');
    const exe = join(root, release.version, 'Nmrc.Desktop.exe');
    const stat = statSync(exe);
    if (!stat.isFile() || stat.size !== release.sizeBytes) throw new Error('Invalid package');
    if (!download) { json(200, release); return true; }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream', 'Content-Length': stat.size,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `attachment; filename="Nmrc.Desktop-${release.version}.exe"`,
    });
    createReadStream(exe).on('error', () => res.destroy()).pipe(res);
  } catch { json(503, { error: 'UPDATE_PACKAGE_INVALID' }); }
  return true;
}
