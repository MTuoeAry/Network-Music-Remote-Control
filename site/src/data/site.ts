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
  updatedAt: '2026-12-26',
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
      { label: '使用流程', href: '/#workflow' },
      { label: '兼容性', href: '/guide#limits' },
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
  'Orange Remote 是供自己和身边朋友日常使用的轻量工具。页面中的双端界面为交互演示，使用示例数据，不连接真实设备。';
