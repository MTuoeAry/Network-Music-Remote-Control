/** Collect the resolved desktop's license texts. No network access or user config reads. */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function generateDesktopNotices(root) {
  const project = readFileSync(join(root, 'apps/desktop/Nmrc.Desktop.csproj'), 'utf8');
  const version = /<Version>([^<]+)<\/Version>/.exec(project)?.[1];
  const assets = JSON.parse(readFileSync(join(root, 'apps/desktop/obj/project.assets.json'), 'utf8'));
  const folders = Object.keys(assets.packageFolders);
  const packages = new Map();
  for (const [key, lib] of Object.entries(assets.libraries)) {
    // Build-only ILLink tasks are not distributed.
    if (lib.type === 'package' && !key.startsWith('Microsoft.NET.ILLink.Tasks/')) packages.set(key, lib.path);
  }
  for (const framework of Object.values(assets.project.frameworks)) {
    for (const dependency of framework.downloadDependencies ?? []) {
      if (!/^(Microsoft\.NETCore\.App\.Runtime\.|Microsoft\.WindowsDesktop\.App\.Runtime\.|Microsoft\.Windows\.SDK\.NET\.Ref$)/.test(dependency.name)) continue;
      const resolvedVersion = /^\[([^,]+),/.exec(dependency.version)?.[1];
      if (!resolvedVersion) throw new Error('Unresolved runtime license version');
      packages.set(`${dependency.name}/${resolvedVersion}`, `${dependency.name.toLowerCase()}/${resolvedVersion}`);
    }
  }
  const groups = new Map();
  const add = (source, label) => {
    const text = readFileSync(source, 'utf8');
    const hash = createHash('sha256').update(text).digest('hex');
    const group = groups.get(hash) ?? { text, labels: [] };
    group.labels.push(label); groups.set(hash, group);
  };
  add(join(root, 'LICENSE'), 'Orange Remote — MIT (project code only)');
  for (const [key, relative] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
    const directory = folders.map(folder => join(folder, relative)).find(existsSync);
    if (!directory) throw new Error(`Missing resolved package: ${key}`);
    const notices = readdirSync(directory).filter(name => /license|third.?party.?notices/i.test(name) && !name.endsWith('.nuspec'));
    if (key.startsWith('QRCoder/1.6.0')) add(join(root, 'licenses/desktop/QRCoder-1.6.0-MIT.txt'), key);
    else if (key.startsWith('MediaToolkit.WebRtc.Native.win-x64/')) add(join(root, 'licenses/desktop/MPL-2.0.txt'),
      key + ' — MPL-2.0 (libdatachannel 0.24.x; statically bundles OpenSSL/libsrtp/libjuice/usrsctp)');
    else if (key.startsWith('Microsoft.Windows.SDK.NET.Ref/')) add(join(root, 'licenses/desktop/Windows-SDK-LICENSE.txt'), key + ' — Microsoft Windows SDK terms (not MIT)');
    else if (!notices.length) throw new Error(`License text not found for ${key}`);
    for (const file of notices.sort()) add(join(directory, file), `${key} — ${file}`);
  }
  const text = `Orange Remote ${version} — Licenses and third-party notices\n\n` +
    'The project code is MIT licensed. Dependencies retain their own terms.\n' +
    'These notices are embedded in this executable and remain available after in-app updates.\n\n' +
    [...groups.values()].map(g => `${'='.repeat(72)}\n${g.labels.join('\n')}\n${'='.repeat(72)}\n\n${g.text}\n`).join('\n');
  writeFileSync(join(root, 'apps/desktop/Assets/THIRD-PARTY-NOTICES.txt'), text);
  return { version, packages: [...packages.keys()], textCount: groups.size, sha256: createHash('sha256').update(text).digest('hex') };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  console.log(JSON.stringify(generateDesktopNotices(root), null, 2));
}
