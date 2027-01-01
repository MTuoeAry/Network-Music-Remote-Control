/**
 * Strict read-only pre-publish guard for Orange Remote.
 * Verifies the remote tag's actual commit, the expected draft ID and state,
 * version consistency, and the SHA-256 of all four assets downloaded through
 * the GitHub REST API. Never modifies the draft, tag or repository.
 * Run after pushing the branch and tag: node tools/check-release-target.mjs <version> <draft-id>
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';

const version = process.argv[2];
assert.match(version ?? '', /^\d+\.\d+\.\d+$/, 'Supply the expected release version');
const tag = 'v' + version;
const repo = 'MTuoeAry/Network-Music-Remote-Control';
const expectedDraftId = Number(process.argv[3]);
assert.ok(Number.isSafeInteger(expectedDraftId) && expectedDraftId > 0, 'Supply the expected GitHub draft ID');
const expectedReleaseName = `Orange Remote ${version}`;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const localCommit = git('rev-parse', `${tag}^{commit}`);
assert.equal(localCommit, git('rev-parse', 'HEAD'), `${tag} must point to the current HEAD`);
console.log('Local release commit:', localCommit);

const csproj = readFileSync(resolve('apps/desktop/Nmrc.Desktop.csproj'), 'utf8');
assert.equal(csproj.match(/<Version>([^<]+)<\/Version>/)?.[1], version, 'Desktop project version');
const latest = JSON.parse(readFileSync(resolve('artifacts/desktop-release/latest.json'), 'utf8'));
const installerMeta = JSON.parse(readFileSync(resolve(`artifacts/desktop-release/installer-${version}.json`), 'utf8'));
assert.equal(latest.version, version, 'latest.json version');
assert.equal(installerMeta.version, version, 'installer metadata version');
console.log('PASS local version metadata:', version);

const token = /^password=(.+)$/m.exec(execFileSync('git', ['credential', 'fill'], {
  input: 'protocol=https\nhost=github.com\n\n',
  stdio: ['pipe', 'pipe', 'ignore'],
}).toString())?.[1];
assert.ok(token, 'GitHub credential unavailable');
const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
const api = 'https://api.github.com';
const json = async (path, init = {}) => {
  const r = await fetch(api + path, { ...init, headers: { ...headers, ...init.headers } });
  if (!r.ok) throw new Error(`${r.status} ${path}: ${await r.text()}`);
  return r.json();
};

// 1. Remote tag must resolve to the exact local release commit.
const remoteTag = await json(`/repos/${repo}/git/ref/tags/${tag}`);
let tagCommit = remoteTag.object.sha;
if (remoteTag.object.type === 'tag')
  tagCommit = (await json(`/repos/${repo}/git/tags/${remoteTag.object.sha}`)).object.sha;
assert.equal(tagCommit, localCommit, `Remote ${tag} must point to local release commit`);
console.log('PASS remote tag commit:', tagCommit);

// 2. Draft identity, state and version.
const release = await json(`/repos/${repo}/releases/${expectedDraftId}`);
assert.ok(release, `${tag} release not found on GitHub`);
assert.equal(release.id, expectedDraftId, 'Unexpected draft ID');
assert.equal(release.draft, true, 'Release must still be a draft');
assert.equal(release.prerelease, false, 'Release must not be marked prerelease');
assert.equal(release.tag_name, tag, 'Release tag must match the version');
assert.equal(release.name, expectedReleaseName, 'Release name must match the version');
console.log('PASS draft identity:', release.id, release.tag_name, release.name, 'draft=', release.draft);

// 3. Four assets, downloaded via the GitHub REST API and hashed as streams.
const files = [
  resolve(`artifacts/desktop-release/${version}/OrangeRemote-Setup-${version}.exe`),
  resolve(`artifacts/desktop-release/${version}/Nmrc.Desktop.exe`),
  resolve(`artifacts/desktop-release/installer-${version}.json`),
  resolve(`artifacts/desktop-release/latest.json`),
];
const shaFile = async path => {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
};
const local = new Map();
for (const path of files)
  local.set(path.split(/[\\/]/).pop(), { size: statSync(path).size, sha256: await shaFile(path) });
assert.equal(installerMeta.file, `OrangeRemote-Setup-${version}.exe`, 'installer metadata file name');
assert.equal(installerMeta.sizeBytes, local.get(installerMeta.file).size, 'installer metadata size');
assert.equal(installerMeta.sha256, local.get(installerMeta.file).sha256, 'installer metadata SHA-256');
assert.equal(latest.sizeBytes, local.get('Nmrc.Desktop.exe').size, 'latest.json size');
assert.equal(latest.sha256, local.get('Nmrc.Desktop.exe').sha256, 'latest.json SHA-256');
console.log('PASS local metadata matches built files');
assert.equal(release.assets.length, files.length, 'Expected exactly four release assets');
assert.equal(new Set(release.assets.map(asset => asset.name)).size, files.length, 'Duplicate release asset');
const assetTimeoutMs = Number(process.env.NMRC_RELEASE_ASSET_TIMEOUT_MS ?? 3600000);
const maxAttempts = Number(process.env.NMRC_RELEASE_ASSET_ATTEMPTS ?? 8);
const assetUrl = asset => `${api}/repos/${repo}/releases/assets/${asset.id}`;
const verifyAsset = async asset => {
  const expected = local.get(asset.name);
  assert.ok(expected, `Unexpected asset: ${asset.name}`);
  assert.equal(asset.size, expected.size, `${asset.name}: asset size metadata mismatch`);
  let hash = createHash('sha256'), bytes = 0, nextReport = 16 * 1024 * 1024;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const headers = { Authorization: `Bearer ${token}`, Accept: 'application/octet-stream' };
      if (bytes > 0) headers.Range = `bytes=${bytes}-`;
      const r = await fetch(assetUrl(asset), { headers, signal: AbortSignal.timeout(assetTimeoutMs) });
      assert.ok(r.ok, `${asset.name}: REST API download failed (${r.status})`);
      if (r.status === 200 && bytes > 0) { hash = createHash('sha256'); bytes = 0; nextReport = 16 * 1024 * 1024; }
      for await (const chunk of Readable.fromWeb(r.body)) {
        hash.update(chunk);
        bytes += chunk.length;
        if (bytes >= nextReport) {
          console.log(`... ${asset.name}: ${Math.round(bytes / 1048576)} / ${Math.round(expected.size / 1048576)} MiB`);
          nextReport += 16 * 1024 * 1024;
        }
      }
      if (bytes === expected.size) break;
      console.log(`... ${asset.name}: interrupted at ${bytes}/${expected.size} bytes, retry ${attempt}/${maxAttempts}`);
    } catch (error) {
      if (attempt === maxAttempts || bytes >= expected.size) throw error;
      console.log(`... ${asset.name}: transient download error (${error.message}), resume at ${bytes} bytes, retry ${attempt + 1}/${maxAttempts}`);
    }
  }
  assert.equal(bytes, expected.size, `${asset.name}: downloaded size mismatch`);
  assert.equal(hash.digest('hex'), expected.sha256, `${asset.name}: SHA-256 mismatch`);
  console.log('PASS REST API asset:', asset.name, asset.id, bytes, expected.sha256);
};
await Promise.all(release.assets.map(verifyAsset));
console.log('PASS strict release target verification (read-only)');
