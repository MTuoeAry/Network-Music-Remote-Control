/**
 * 下载与发布信息。
 *
 * 真实约束（截至 2026-12-11）：
 * - 发布仓库 `MTuoeAry/Network-Music-Remote-Control` 是私有仓库；
 * - 云端更新接口 `/api/desktop/update*` 需要设备授权，匿名访问返回 401；
 * - 每台电脑必须使用单独签发的设备授权文件。
 * 因此官网**没有**公开下载直链：安装包与设备授权文件由维护者私下提供。
 *
 * 如果以后开放公开下载（例如把安装包放到公开仓库或对象存储），
 * 只需把 `installerUrl` 填成真实地址，页面会自动切换成直接下载按钮，
 * 不需要改任何模板。
 */

export interface Artifact {
  name: string;
  role: string;
  sizeBytes: number;
  sha256: string;
  /** 该文件是否可公开下载；当前均为 false */
  public: boolean;
}

export const release = {
  version: '0.4.3',
  channel: '稳定版',
  releasedAt: '2026-12-11',
  summary: '正式云端中转、当前用户安装包与原生更新链路全部收尾，是目前的稳定版本。',
  /** 公开下载直链；为 null 时页面展示「向维护者索取」的真实流程 */
  installerUrl: null as string | null,
} as const;

export const artifacts: Artifact[] = [
  {
    name: 'OrangeRemote-Setup-0.4.3.exe',
    role: 'Windows 安装包（推荐）',
    sizeBytes: 54020059,
    sha256: 'a1fcb669b99bf3d7324a18b3f2f43ee7b9859b0e2a0e49ad8f91922666081197',
    public: false,
  },
  {
    name: 'Nmrc.Desktop.exe',
    role: '客户端内置更新使用的单文件程序',
    sizeBytes: 192608484,
    sha256: '7f1af32fb87cc2d11073c9a0ecc5fa9193947b3fd63d57a5b3378b42da0fd7b0',
    public: false,
  },
];

export const specs: { label: string; value: string }[] = [
  { label: '支持系统', value: 'Windows 10 19041 及以上 / Windows 11' },
  { label: '安装方式', value: '当前用户安装，不需要管理员权限，自带运行所需组件' },
  { label: '安装位置', value: '%LOCALAPPDATA%\\Programs\\Orange Remote' },
  { label: '配置与身份', value: '%APPDATA%\\Nmrc\\config.json（卸载时默认保留）' },
  { label: '手机端', value: '浏览器或主屏幕 PWA，不需要安装 App' },
  { label: '代码签名', value: '暂未签名，首次运行可能被 Windows 提示未知发布者' },
];

export interface ObtainStep {
  title: string;
  body: string;
}

export const obtainSteps: ObtainStep[] = [
  {
    title: '向维护者索取安装包',
    body: '安装包存放在私有仓库里，没有公开下载链接。把安装包发给你即可，不需要 GitHub、Cloudflare 或任何开发者账号。',
  },
  {
    title: '每台电脑单独拿一份设备授权文件',
    body: '客户端首次启动时需要导入一个 .device.json 文件。维护者会为你的电脑单独签发一份，不要和别人共用，也不要公开分享。',
  },
  {
    title: '安装、导入授权、扫码绑定',
    body: '按默认选项安装 → 首次启动选择授权文件 → 在「设备管理」生成二维码 → 手机扫码并在电脑上确认。',
  },
];

export const updateInfo = {
  title: '之后怎么更新',
  body: '客户端内「设置 → 检查更新 → 安装并重启」即可。更新会校验版本、文件大小和 SHA-256，安装失败会自动恢复原来的程序；设置和手机授权都会保留。',
  uninstall:
    '卸载可以从 Windows 的应用列表执行。配置和手机授权默认保留，重新安装后可以继续使用，不需要重新绑定。',
};

export function formatBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB（${bytes.toLocaleString('en-US')} 字节）`;
}
