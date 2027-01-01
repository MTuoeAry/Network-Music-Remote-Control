/** 构建只供已注册客户端下载的版本化更新包。 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateDesktopNotices } from './generate-desktop-notices.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const configuredVersion = /<Version>([^<]+)<\/Version>/.exec(readFileSync(join(root, 'apps/desktop/Nmrc.Desktop.csproj'), 'utf8'))?.[1];
const version = process.argv[2] ?? configuredVersion;
if (!version || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)) throw new Error('Invalid desktop version');
const releaseRoot = join(root, 'artifacts/desktop-release');
if (existsSync(join(releaseRoot, `${version}.json`))) throw new Error(`Version ${version} already exists; publish a new version instead`);
const output = join(releaseRoot, version);
const restored = spawnSync('dotnet', ['restore', join(root, 'apps/desktop'), '-r', 'win-x64', '-p:EnableLanDirect=true'], { stdio: 'inherit' });
if (restored.status !== 0) process.exit(restored.status ?? 1);
const notices = generateDesktopNotices(root);
if (notices.version !== version) throw new Error('Release version must match the project and embedded notices');
if (!notices.packages.some(key => key.startsWith('MediaToolkit.WebRtc.Native.win-x64/')))
  throw new Error('Release build is missing the LAN direct native library');
const result = spawnSync('dotnet', ['publish', join(root, 'apps/desktop'), '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true',
  '-p:PublishSingleFile=true', '-p:IncludeNativeLibrariesForSelfExtract=true', '-p:EnableLanDirect=true',
  '-p:DebugType=none', `-p:Version=${version}`, '-o', output], { stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status ?? 1);
const exe = join(output, 'Nmrc.Desktop.exe');
const digest = createHash('sha256');
for await (const data of createReadStream(exe)) digest.update(data);
const release = { version, sha256: digest.digest('hex'), sizeBytes: statSync(exe).size };
mkdirSync(releaseRoot, { recursive: true });
writeFileSync(join(releaseRoot, `${version}.json`), JSON.stringify(release, null, 2));
writeFileSync(join(releaseRoot, 'latest.json.tmp'), JSON.stringify(release, null, 2));
renameSync(join(releaseRoot, 'latest.json.tmp'), join(releaseRoot, 'latest.json'));
console.log(`Desktop release ready: ${version} (${release.sizeBytes} bytes)`);
