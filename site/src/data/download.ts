/** Verified GitHub Release metadata. Keep the versioned asset URL and digest together. */
export const release = {
  version: '0.5.0',
  channel: '稳定版',
  releasedAt: '2027-01-01',
  installerUrl: 'https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/download/v0.5.0/OrangeRemote-Setup-0.5.0.exe',
} as const;

export const installer = {
  name: 'OrangeRemote-Setup-0.5.0.exe',
  sizeBytes: 57546029,
  sha256: '0889373d8e810548734a0b772a87d1da077d7b9a96cc0443a2716caa71142928',
  requirements: 'Windows 10（19041+）或 Windows 11 · x64',
} as const;

export function formatBytes(bytes: number): string {
  return `约 ${Math.round(bytes / 1_000_000)} MB`;
}
