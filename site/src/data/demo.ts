/** 虚构曲目仅用于本地演示。封面和整页场景共用同一个本地资源。 */
export const demoTracks = [
  { title: '海岸来信', artist: 'North of Blue', cover: '/covers/coast-sunset.webp', scene: 'coast' },
  { title: '晚风经过', artist: 'After the Rain', cover: '/covers/evening-v2.webp', scene: 'evening' },
  { title: '林间慢调', artist: 'Quiet Hours', cover: '/covers/woodland-v2.webp', scene: 'woodland' },
] as const;

export const timerPresets = [15, 30, 60] as const;
export const demoDeviceName = '我的电脑';
export const demoInitialVolume = 64;
