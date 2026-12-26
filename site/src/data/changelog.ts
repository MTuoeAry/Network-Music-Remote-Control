/**
 * 版本更新日志。
 *
 * 依据 doc/ROADMAP.md、doc/HANDOVER.md、doc/TESTING.md 的实际记录整理，
 * 不写入没有真正发生过的变更。0.4.x 之前的版本运行在已停用的本机服务端架构上，
 * 页面会如实标注，避免让读者以为旧版本仍然可用。
 */

export interface ReleaseItem {
  text: string;
  /** 该条描述的是限制或未交付项 */
  limit?: boolean;
}

export interface ReleaseGroup {
  name: string;
  items: ReleaseItem[];
}

export interface ReleaseEntry {
  version: string;
  date: string;
  channel: 'stable' | 'candidate' | 'legacy';
  title: string;
  groups: ReleaseGroup[];
}

export const releases: ReleaseEntry[] = [
  {
    version: '0.4.5',
    date: '2026-12-26',
    channel: 'stable',
    title: '新电脑安装后即可扫码',
    groups: [{
      name: '首次连接与恢复',
      items: [
        { text: '新电脑首次联网自动登记并显示二维码。用手机扫码，在电脑上确认即可绑定。' },
        { text: '连接中断后可以继续上次的登记，提前重试不会延长等待时间。' },
        { text: '已有电脑保留原身份和手机授权。需要恢复时，可以在安装时选择原授权文件。' },
      ],
    }],
  },
  {
    version: '0.4.4',
    date: '2026-12-14',
    channel: 'stable',
    title: '安全与许可更新',
    groups: [
      {
        name: '改进',
        items: [
          { text: '升级至 .NET 10.0.16，移除未使用的旧依赖，并修复开发和官网依赖的已知安全问题。' },
          { text: '项目自有代码采用 MIT；客户端内可查看当前版本的开源许可与第三方声明。' },
          { text: '官网直接下载官方 GitHub Release 安装包，校验信息默认折叠。' },
          { text: '保留原配置、设备与手机授权、扫码绑定及内置更新方式，无需重新配对。' },
        ],
      },
      {
        name: '限制',
        items: [{ text: '安装包仍未做发行代码签名。', limit: true }],
      },
    ],
  },
  {
    version: '0.4.3',
    date: '2026-12-11',
    channel: 'stable',
    title: '云端中转、安装包与更新链路收尾',
    groups: [
      {
        name: '新增与改进',
        items: [
          { text: '正式启用云端中转：手机与电脑通过云端转发指令，不再依赖本机服务端、公网 IP 或同一个 Wi-Fi。' },
          { text: '提供当前用户安装包，自带运行所需组件，安装不需要管理员权限。' },
          { text: '客户端内置更新走通完整链路：检查、下载、校验版本 / 大小 / SHA-256、安装，失败自动恢复。' },
          { text: '手机端界面重做：绑定首页、扫码与手动输入、等待电脑确认等页面统一了视觉与错误提示。' },
          { text: '首次启动支持导入设备授权文件，每台电脑使用独立身份。' },
        ],
      },
      {
        name: '限制',
        items: [
          { text: '安装包暂未做代码签名。', limit: true },
          { text: '播放进度、循环与随机模式仍未提供。', limit: true },
        ],
      },
    ],
  },
  {
    version: '0.4.1',
    date: '2026-12-11',
    channel: 'candidate',
    title: '云端中转候选版（预发布，已被 0.4.3 取代）',
    groups: [
      {
        name: '说明',
        items: [
          { text: '用于验证云端中转与旧手机凭证迁移的候选版本，发布时标记为预发布，不是稳定最新版。' },
          { text: '保留为云端兼容的回滚客户端：需要退回时优先使用它，而不是更早的版本。' },
        ],
      },
    ],
  },
  {
    version: '0.3.2',
    date: '2026-12-11',
    channel: 'legacy',
    title: '定时暂停增强与固定播放器',
    groups: [
      {
        name: '新增',
        items: [
          { text: '定时暂停支持 1–180 分钟自定义，记住上次成功设置的时长，计时中可「再加 10 分钟」。' },
          { text: '计时在电脑上进行，活动期间定期上报真实剩余时间，不依赖手机页面或网络。' },
          { text: '可以固定当前播放器；目标退出后等待，不回退去控制其他应用。' },
        ],
      },
      {
        name: '限制',
        items: [{ text: '该版本仍依赖本机服务端与隧道，架构已停用。', limit: true }],
      },
    ],
  },
  {
    version: '0.2.4',
    date: '2026-12-11',
    channel: 'legacy',
    title: '桌面状态与文案复核',
    groups: [
      {
        name: '改进',
        items: [
          { text: '区分「尚未检测到播放会话」与「当前播放器未提供该能力」，不再把缺失数据说成不支持。' },
          { text: '二维码有效期与操作反馈分开展示；诊断信息区分当前运行地址与重启后地址。' },
        ],
      },
    ],
  },
  {
    version: '0.2.1',
    date: '2026-12-11',
    channel: 'legacy',
    title: '桌面界面重构，确定 Orange Remote 品牌',
    groups: [
      {
        name: '改进',
        items: [
          { text: '重排运行概览、设备管理与设置三个页面，统一深色绿色强调与线性图标。' },
          { text: '低频的技术信息默认折叠，窗口可缩放。' },
        ],
      },
    ],
  },
  {
    version: '0.1.9',
    date: '2026-12-10',
    channel: 'legacy',
    title: '高清封面兼容合唱曲目',
    groups: [
      {
        name: '修复',
        items: [
          { text: '合唱歌曲只上报其中一位歌手时，也能正确匹配到高清封面（实测 135px → 1024px）。' },
        ],
      },
    ],
  },
  {
    version: '0.1.6',
    date: '2026-12-10',
    channel: 'legacy',
    title: '日常使用稳定性',
    groups: [
      {
        name: '改进',
        items: [
          { text: '配置写入更安全，损坏时先从备份恢复，身份无法确认时停止而不是重新注册。' },
          { text: '弱网下页面回退到缓存外壳，握手超时会自动重建连接。' },
          { text: '更新支持取消与重试；手机控制页原位更新，拖动音量时不会被刷新打断。' },
        ],
      },
    ],
  },
  {
    version: '0.1.3',
    date: '2026-12-08',
    channel: 'legacy',
    title: '客户端内更新、诊断与网页扫码',
    groups: [
      {
        name: '新增',
        items: [
          { text: '设置页可检查并安装更新、查看真实版本、复制不含凭证的诊断信息。' },
          { text: '手机端除了输入绑定码，也可以直接用相机或二维码图片绑定。' },
        ],
      },
    ],
  },
];

export const channelLabel: Record<ReleaseEntry['channel'], string> = {
  stable: '稳定版',
  candidate: '候选版',
  legacy: '旧架构',
};
