/** Verified GitHub Release metadata. Keep the versioned asset URL and digest together. */
export const release = {
  version: '0.4.4',
  channel: '稳定版',
  releasedAt: '2026-12-14',
  installerUrl: 'https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/download/v0.4.4/OrangeRemote-Setup-0.4.4.exe',
} as const;

export const installer = {
  name: 'OrangeRemote-Setup-0.4.4.exe',
  sizeBytes: 55431631,
  sha256: '0376ee2cddd4b71d3fbecd805ad9c5072e12588cc01e155e05d9cf405ccdef06',
  requirements: 'Windows 10（19041+）或 Windows 11 · x64',
} as const;

export function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
