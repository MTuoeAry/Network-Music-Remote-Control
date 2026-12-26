/** Keep the homepage small; detailed capabilities belong in the guide. */
export const homeFeatures = [
  { icon: 'phone', title: '随手打开', body: '手机浏览器就是遥控器。添加到主屏幕，下次点开图标就能用。' },
  { icon: 'globe', title: '跨网连接', body: '电脑连着家里的宽带，手机用流量，也能切到下一首。' },
  { icon: 'volume', title: '控制电脑音量', body: '在手机上调节 Windows 系统主音量，或轻点扬声器静音。' },
] as const;

export const sleepFeature = {
  title: '听着歌，慢慢睡着。',
  body: '睡前用手机设好倒计时，电脑会在时间到时暂停音乐。只要电脑保持唤醒，手机熄屏也不影响计时。',
} as const;

export const homeSteps = [
  { title: '下载安装', href: '/download', body: '按默认选项安装 Windows 客户端，首次连接成功后会自动显示二维码。' },
  { title: '扫码绑定', href: '/guide#pair', body: '用手机相机扫码，核对两端的确认码，在电脑上点「允许」。' },
  { title: '开始控制', href: '/guide#control', body: '在电脑上播放音乐，拿起手机就能切歌、调音量或设置定时暂停。' },
] as const;
