/**
 * 站点级配置：品牌、导航、页脚、默认元信息。
 * 页面与组件从这里取数据，不要在模板里写死文案。
 */

export const site = {
  name: 'Orange Remote',
  tagline: '离开书桌，音乐仍在掌心。',
  description:
    '用手机控制 Windows 电脑上的音乐。播放、切歌、调节系统音量、定时暂停，无需安装手机 App，也不必连接同一个 Wi-Fi。',
  /** 正式手机遥控器入口（真实线上地址） */
  remoteUrl: 'https://music.orangestar.asia/',
  /** 站点自身地址，用于绝对链接与分享卡片 */
  origin: 'https://music.orangestar.asia',
  locale: 'zh-CN',
  updatedAt: '2026-12-11',
} as const;

export interface NavItem {
  label: string;
  href: string;
  /** 在手机视口优先展示 */
  mobile?: boolean;
}

export const nav: NavItem[] = [
  { label: '功能', href: '/#features' },
  { label: '使用指南', href: '/guide' },
  { label: '更新日志', href: '/changelog' },
  { label: '下载', href: '/download' },
];

export interface FooterColumn {
  title: string;
  links: { label: string; href: string; external?: boolean }[];
}

export const footerColumns: FooterColumn[] = [
  {
    title: '产品',
    links: [
      { label: '核心功能', href: '/#features' },
      { label: '使用场景', href: '/#scenarios' },
      { label: '兼容性', href: '/#compatibility' },
    ],
  },
  {
    title: '获取与文档',
    links: [
      { label: '下载中心', href: '/download' },
      { label: '手机遥控器', href: site.remoteUrl, external: true },
      { label: '使用指南', href: '/guide' },
      { label: '更新日志', href: '/changelog' },
    ],
  },
  {
    title: '说明',
    links: [
      { label: '隐私说明', href: '/privacy' },
      { label: '已知限制', href: '/guide#limits' },
    ],
  },
];

export const footerNote =
  'Orange Remote 是由个人开发者制作、供自己和身边朋友日常使用的轻量工具，不面向公众发行。页面中的双端界面为产品演示，使用固定示例数据，不连接任何真实设备。';
