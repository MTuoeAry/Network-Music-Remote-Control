export const sleepFeature = {
  title: '听着歌，慢慢睡着。',
  body: '用手机定好时间，电脑到点就暂停。手机锁屏也能计时，电脑保持唤醒就好。',
} as const;

export const homeSteps = [
  { title: '电脑上安装', href: '/download', body: '下载并打开 Orange Remote，连上网后就会出现二维码。' },
  { title: '用手机扫码', href: '/guide#pair', body: '用相机扫电脑上的二维码。确认两边数字相同，点电脑上的「允许」。' },
  { title: '放首歌试试', href: '/guide#control', body: '用电脑播放一首歌，再用手机切歌、调音量或定时暂停。' },
] as const;
