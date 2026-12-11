/**
 * 产品能力与限制。
 *
 * 口径来源：doc/HANDOVER.md、doc/TESTING.md（1.37–1.41）、doc/DESIGN.md、
 * apps/web/src/view.ts、apps/desktop/Theme/Tokens.xaml。
 * 只写已交付且已验证的能力；未支持的能力集中写在
 * src/content/guide/06-limits.md，页面必须如实呈现，不允许为了好看而补齐。
 */

export interface Feature {
  /** 序号，编辑式列表用 */
  no: string;
  title: string;
  body: string;
  icon: 'phone' | 'globe' | 'volume' | 'disc' | 'qr' | 'moon' | 'pin' | 'shield';
  /** 需要补充的限制说明；有则显示在条目下方 */
  note?: string;
}

export const features: Feature[] = [
  {
    no: '01',
    title: '手机不用装 App',
    body: '用手机浏览器打开就能用，也可以「添加到主屏幕」当一个小工具。扫一次码绑定，之后点开图标直接进入遥控页。',
    icon: 'phone',
  },
  {
    no: '02',
    title: '不必连同一个 Wi-Fi',
    body: '电脑接宽带、手机用蜂窝网络也能控制。出差、躺沙发、换房间，都不用为了切歌把手机切回局域网。',
    icon: 'globe',
  },
  {
    no: '03',
    title: '播放、切歌和系统音量',
    body: '播放、暂停、上一首、下一首，加上 Windows 系统音量与静音。操作等待电脑确认，断线时明确显示连接状态。',
    icon: 'volume',
    note: '调节的是 Windows 系统主音量，不是播放器内部的音量滑块。',
  },
  {
    no: '04',
    title: '歌名、歌手和封面',
    body: '正在放什么，手机上抬眼就能看到。封面取自播放器自身的高清图源，能拿到原图就用原图。',
    icon: 'disc',
  },
  {
    no: '05',
    title: '扫码绑定，电脑确认',
    body: '桌面端生成二维码，手机扫一扫，在电脑上核对确认后完成绑定。配对码一次有效、5 分钟内使用。',
    icon: 'qr',
  },
  {
    no: '06',
    title: '睡前定时暂停',
    body: '选好时长，到点电脑自动暂停音乐。计时在电脑上进行，手机关掉页面或断网都不影响。',
    icon: 'moon',
    note: '定时只暂停播放，不会关机，也不会唤醒处于睡眠状态的电脑。',
  },
  {
    no: '07',
    title: '只控制你想控制的那个播放器',
    body: '电脑上同时开着几个音乐软件时，可以把遥控固定到其中一个；它退出后不会误控别的程序。',
    icon: 'pin',
  },
  {
    no: '08',
    title: '授权随时可撤销',
    body: '桌面端「设备管理」里能看到已绑定的手机，随时可以撤销。撤销后该手机立即失效，需要重新扫码。',
    icon: 'shield',
  },
];

export interface CompatCell {
  label: string;
  title: string;
  body: string;
  /** 是否经过真实验证；未验证项在界面上不标绿 */
  verified: boolean;
}

export const compatibility: CompatCell[] = [
  {
    label: '电脑系统',
    title: 'Windows 10 / 11',
    body: '需要 Windows 10 19041 及以上。客户端常驻系统托盘，可设置开机自动启动。',
    verified: true,
  },
  {
    label: '音乐播放器',
    title: '网易云音乐',
    body: '已在 3.1.45 版本上实测播放、切歌、歌曲信息与封面。其他播放器未逐一验证。',
    verified: true,
  },
  {
    label: '手机端',
    title: '浏览器 / 主屏幕',
    body: 'iPhone Safari 与主屏幕图标已实测；Android 浏览器未做真机验证。',
    verified: true,
  },
  {
    label: '网络',
    title: '跨网络可用',
    body: '手机用蜂窝网络、电脑用宽带即可，不要求同一个 Wi-Fi，也不要求公网 IP。',
    verified: true,
  },
];

export interface Scenario {
  key: string;
  tab: string;
  title: string;
  body: string;
  actions: string;
}

export const scenarios: Scenario[] = [
  {
    key: 'sleep',
    tab: '睡前听歌',
    title: '躺下之后，把音量调轻再定个时',
    body: '电脑音箱正放着晚安歌单。躺好之后不用再起身碰鼠标，点开主屏幕上的 Orange Remote，把系统音量调低几格，设好定时暂停，听着音乐自然入睡。',
    actions: '常用操作：系统音量 · 定时暂停',
  },
  {
    key: 'room',
    tab: '离开书桌',
    title: '去厨房、阳台或别的房间，歌不用停',
    body: '人不在电脑前，但歌还在放。想换一首、或者觉得太吵，随手在手机上点一下就行，不用走回去。',
    actions: '常用操作：上一首 · 下一首 · 静音',
  },
  {
    key: 'network',
    tab: '出门在外',
    title: '手机用流量，也能遥控家里的电脑',
    body: '只要电脑开着并且联网，手机在地铁上、在公司、在外地，都能查看电脑正在放什么并控制它。不需要为它配置公网地址或端口映射。',
    actions: '常用操作：查看歌曲 · 播放 / 暂停',
  },
];

export interface WorkflowStep {
  title: string;
  body: string;
  detail: string;
}

export const workflow: WorkflowStep[] = [
  {
    title: '在电脑上运行客户端',
    body: '安装后启动，它会安静地待在系统托盘里，并自动识别电脑正在播放的音乐。',
    detail: '先把播放器打开并开始播放，客户端才能读到歌曲信息。没有任何播放会话时，手机上会显示「还没有播放音乐」，不会编造内容。',
  },
  {
    title: '手机扫码，在电脑上确认',
    body: '在桌面端「设备管理」生成二维码，用手机相机或浏览器扫描，然后在电脑上核对确认。',
    detail: '配对码一次有效、5 分钟内使用；换一次码，旧的立即作废。绑定完成后，手机会拿到只属于这台电脑的长期凭证。',
  },
  {
    title: '添加到主屏幕',
    body: '把遥控页添加到手机主屏幕，以后点开图标直接进入控制页，不用再扫码。',
    detail: '长期凭证保存在浏览器的安全 Cookie 里，清理脚本存储不会轻易丢绑定。解除绑定或被撤销时，本地凭证会一并清除。',
  },
];
