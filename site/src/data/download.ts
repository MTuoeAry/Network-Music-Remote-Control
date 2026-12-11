/** Verified GitHub Release metadata. Keep the versioned asset URL and digest together. */
export const release = {
  version: '0.4.3',
  channel: '稳定版',
  releasedAt: '2026-12-11',
  installerUrl: 'https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/download/v0.4.3/OrangeRemote-Setup-0.4.3.exe',
} as const;

export const installer = {
  name: 'OrangeRemote-Setup-0.4.3.exe',
  sizeBytes: 54020059,
  sha256: 'a1fcb669b99bf3d7324a18b3f2f43ee7b9859b0e2a0e49ad8f91922666081197',
  requirements: 'Windows 10（19041+）或 Windows 11 · x64',
} as const;

export function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
