/** Build-only dependency: Inno Setup. The distributed app remains self-contained. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const releaseRoot = join(root, 'artifacts/desktop-release');
const info = JSON.parse(readFileSync(join(releaseRoot, 'latest.json'), 'utf8'));
if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(info.version)) throw new Error('Invalid release version');
const output = join(releaseRoot, info.version);
const payload = join(output, 'Nmrc.Desktop.exe');
const digest = async (file) => {
  const hash = createHash('sha256');
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest('hex');
};
if (statSync(payload).size !== info.sizeBytes || await digest(payload) !== info.sha256)
  throw new Error('Desktop payload differs from the versioned update metadata');
const assets = JSON.parse(readFileSync(join(root, 'apps/desktop/obj/project.assets.json'), 'utf8'));
if (!Object.keys(assets.libraries).some(key => key.startsWith('MediaToolkit.WebRtc.Native.win-x64/')))
  throw new Error('Desktop restore is missing the LAN direct native library; rebuild with package-desktop.mjs');
const notices = readFileSync(join(root, 'apps/desktop/Assets/THIRD-PARTY-NOTICES.txt'), 'utf8');
if (!notices.includes(`Orange Remote ${info.version} —`) || !notices.includes('MediaToolkit.WebRtc.Native.win-x64/'))
  throw new Error('Embedded third-party notices do not match this release');
const setup = join(output, `OrangeRemote-Setup-${info.version}.exe`);
if (existsSync(setup)) throw new Error('Installer already exists; never overwrite a published version');
const compiler = process.env.ISCC_PATH ?? 'ISCC.exe';
const result = spawnSync(compiler, [
  `/DReleaseVersion=${info.version}`, `/DPublishDir=${output}`, `/DInstallerOutput=${output}`,
  join(root, 'installer/OrangeRemote.iss'),
], { stdio: 'inherit' });
if (result.error) throw new Error('Inno Setup compiler not found. Set ISCC_PATH to the installed ISCC.exe');
if (result.status !== 0) process.exit(result.status ?? 1);
const metadata = { version: info.version, file: `OrangeRemote-Setup-${info.version}.exe`, sizeBytes: statSync(setup).size, sha256: await digest(setup) };
writeFileSync(join(releaseRoot, `installer-${info.version}.json`), JSON.stringify(metadata, null, 2) + '\n', { flag: 'wx' });
console.log(`Installer ready: ${metadata.file} (${metadata.sizeBytes} bytes)`);
