/**
 * 首屏双端演示使用的固定示例数据。
 *
 * 这些曲目、歌手与封面都是为演示虚构的，不对应任何真实歌曲，
 * 也不代表软件当前正在播放的内容。演示不连接任何真实设备。
 */

export interface DemoTrack {
  title: string;
  artist: string;
  /** 手机与桌面端显示的播放器名 */
  player: string;
  cover: string;
  /** 封面氛围色：仅用于页面背景的极低透明度晕染 */
  ambientPrimary: string;
  ambientSecondary: string;
}

export const demoTracks: DemoTrack[] = [
  {
    title: '柑橘午后',
    artist: '林间声室',
    player: '网易云音乐',
    cover: '/covers/citrus.svg',
    ambientPrimary: 'rgba(22, 156, 70, 0.14)',
    ambientSecondary: 'rgba(232, 93, 26, 0.11)',
  },
  {
    title: '雨窗微光',
    artist: '夜行频率',
    player: '网易云音乐',
    cover: '/covers/dusk.svg',
    ambientPrimary: 'rgba(30, 64, 110, 0.14)',
    ambientSecondary: 'rgba(232, 145, 58, 0.13)',
  },
  {
    title: '静物回响',
    artist: 'Atelier Mono',
    player: '网易云音乐',
    cover: '/covers/mono.svg',
    ambientPrimary: 'rgba(20, 22, 20, 0.1)',
    ambientSecondary: 'rgba(206, 102, 54, 0.14)',
  },
];

/** 真实手机端提供的定时档位（见 apps/web/src/view.ts） */
export const timerPresets = [15, 30, 60] as const;

export const demoDeviceName = '我的电脑';
export const demoInitialVolume = 64;
