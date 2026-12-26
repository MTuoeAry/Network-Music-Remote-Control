/** Verified GitHub Release metadata. Keep the versioned asset URL and digest together. */
export const release = {
  version: '0.4.5',
  channel: '稳定版',
  releasedAt: '2026-12-26',
  installerUrl: 'https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/download/v0.4.5/OrangeRemote-Setup-0.4.5.exe',
} as const;

export const installer = {
  name: 'OrangeRemote-Setup-0.4.5.exe',
  sizeBytes: 55453802,
  sha256: '10bf21b6d16055450be5a8f37e7ef99297ccca21768ce6786ea2e3d2c63a0805',
  requirements: 'Windows 10（19041+）或 Windows 11 · x64',
} as const;

export function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
