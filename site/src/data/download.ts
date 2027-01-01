/** Verified GitHub Release metadata. Keep the versioned asset URL and digest together. */
export const release = {
  version: '0.5.1',
  channel: '稳定版',
  releasedAt: '2027-01-02',
  installerUrl: 'https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/download/v0.5.1/OrangeRemote-Setup-0.5.1.exe',
} as const;

export const installer = {
  name: 'OrangeRemote-Setup-0.5.1.exe',
  sizeBytes: 57550281,
  sha256: '22011985ebc9b15a1c8a5223e310f9f2354d429b9f4d3591fe6a0108a3ff91ac',
  requirements: 'Windows 10（19041+）或 Windows 11 · x64',
} as const;

export function formatBytes(bytes: number): string {
  return `约 ${Math.round(bytes / 1_000_000)} MB`;
}
