/**
 * 站点级配置：品牌、导航、页脚、默认元信息。
 * 页面与组件从这里取数据，不要在模板里写死文案。
 */

export const site = {
  name: 'Orange Remote',
  tagline: '换首歌，不用起身。',
  repository: 'https://github.com/MTuoeAry/Network-Music-Remote-Control',
  description:
    '用手机控制 Windows 电脑上的音乐。播放、切歌、调节系统音量、定时暂停，无需安装手机 App，也不必连接同一个 Wi-Fi。',
  /** 正式手机遥控器入口（真实线上地址） */
  remoteUrl: 'https://music.orangestar.asia/',
  locale: 'zh-CN',
} as const;

export const nav = [
  { label: '第一次使用', href: '/#workflow' },
  { label: '常见问题', href: '/guide' },
] as const;
