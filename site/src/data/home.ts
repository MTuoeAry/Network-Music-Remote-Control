/** Keep the homepage small; detailed capabilities belong in the guide. */
export const homeFeatures = [
  { icon: 'phone', title: '手机打开，就能用', body: '浏览器里就有遥控器，也能添加到主屏幕。' },
  { icon: 'globe', title: '不必在同一个 Wi-Fi', body: '电脑连宽带，手机用蜂窝，也能轻松连接。' },
  { icon: 'volume', title: '常用控制，都在手边', body: '播放、切歌，或调节 Windows 系统音量。' },
  { icon: 'moon', title: '睡前设定，到点暂停', body: '计时交给电脑，手机熄屏也没关系。' },
] as const;
export const homeSteps = [
  { title: '下载安装', body: '安装 Windows 客户端，首次联网自动显示二维码。' },
  { title: '扫码绑定', body: '手机扫描电脑二维码，在电脑上确认。' },
  { title: '开始控制', body: '打开喜欢的音乐，剩下的交给手机。' },
] as const;
