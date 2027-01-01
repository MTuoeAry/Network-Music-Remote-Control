/**
 * Pre-publish guard: the GitHub v0.5.0 Release must point to the exact local
 * release commit, and its assets must match the locally built files byte for byte.
 * Run after pushing the branch and tag, before publishing the draft.
 * Optional --retarget sets the draft's target_commitish to the pushed tag first.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';

const version = '0.5.0';
const tag = 'v' + version;
const repo = 'MTuoeAry/Network-Music-Remote-Control';
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const localCommit = git('rev-parse', `${tag}^{commit}`);
const head = git('rev-parse', 'HEAD');
assert.equal(localCommit, head, `${tag} must point to the current HEAD`);
console.log('Local release commit:', localCommit);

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

const release = (await json(`/repos/${repo}/releases`)).find(r => r.tag_name === tag);
assert.ok(release, `${tag} release not found on GitHub`);
if (process.argv.includes('--retarget')) {
  assert.equal(release.draft, true, 'Only a draft may be retargeted automatically');
  const updated = await json(`/repos/${repo}/releases/${release.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target_commitish: tag }),
  });
  console.log('Draft target_commitish set to:', updated.target_commitish);
  Object.assign(release, updated);
}
assert.equal(release.target_commitish, tag, 'Draft target_commitish must be the version tag');
const remoteTag = await json(`/repos/${repo}/git/ref/tags/${tag}`);
let tagCommit = remoteTag.object.sha;
if (remoteTag.object.type === 'tag')
  tagCommit = (await json(`/repos/${repo}/git/tags/${remoteTag.object.sha}`)).object.sha;
assert.equal(tagCommit, localCommit, `Remote ${tag} must point to local release commit`);
const releaseCommit = await json(`/repos/${repo}/commits/${encodeURIComponent(release.target_commitish)}`);
assert.equal(releaseCommit.sha, localCommit, 'Release target_commitish must resolve to the local release commit');
console.log('PASS GitHub tag and release target match local commit:', tagCommit);

const files = [
  resolve(`artifacts/desktop-release/${version}/OrangeRemote-Setup-${version}.exe`),
  resolve(`artifacts/desktop-release/${version}/Nmrc.Desktop.exe`),
  resolve(`artifacts/desktop-release/installer-${version}.json`),
  resolve(`artifacts/desktop-release/latest.json`),
];
const sha = async path => {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk);
  return h.digest('hex');
};
const local = new Map();
for (const path of files) local.set(path.split(/[\\/]/).pop(), { size: (await import('node:fs')).statSync(path).size, sha256: await sha(path) });
assert.equal(release.assets.length, files.length, 'Expected exactly four release assets');
for (const asset of release.assets) {
  const expected = local.get(asset.name);
  assert.ok(expected, `Unexpected asset: ${asset.name}`);
  assert.equal(asset.size, expected.size, `${asset.name}: size mismatch`);
  const r = await fetch(asset.browser_download_url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/octet-stream' } });
  assert.ok(r.ok, `${asset.name}: download failed (${r.status})`);
  const digest = createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex');
  assert.equal(digest, expected.sha256, `${asset.name}: SHA-256 mismatch`);
  console.log('PASS asset:', asset.name, asset.size, digest);
}
console.log('PASS release target and assets verified; draft=', release.draft);
