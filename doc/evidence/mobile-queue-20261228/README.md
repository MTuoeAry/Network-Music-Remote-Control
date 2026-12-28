# 手机队列与点歌验证

2026-12-28，分支 `codex/mobile-queue`。本地构建，未部署，未替换已安装客户端，蜂窝网仍暂停验证。

## 真实播放器

Windows 网易云音乐 3.1.45.205680，隔离的 AppService、仅监听 127.0.0.1 的 Node 内存中继、Edge 390×844 移动触控模拟。没有使用真实手机。桌面服务只读本地队列，手机请求第 0、30 两个偏移，共 50 个不同 ID，当前第 11 首的 ID 和标题与摘要、播放器元数据及手机高亮对应。先前独立探针做过[逐行核对](../queue-20261228/README.md)。

在原曲暂停、无睡眠定时、原曲位置和应用音量可读的状态下，临时把网易云应用音量调到 0，保持系统音量。打开手机队列并触控第 20 首，确认切歌后再触控第 11 首。先看网易云目标行高亮，再核对 Windows 会话、唯一曲目匹配、时长、同曲两次进度至少增加 0.5 秒。手机需收到成功回执和对应的播放中状态。没有采集扬声器输出，没有从 Windows 独立读出网易云数字 ID。

| 最终回归 | 到第 20 首 | 回第 11 首 | 收尾 |
| --- | --- | --- | --- |
| 最小化 | 12.197 秒 | 12.442 秒 | 原曲曲首暂停，读回 0.41 秒 |
| 隐藏主窗 | 12.602 秒 | 12.033 秒 | 原曲曲首暂停，读回 0.41 秒 |

耗时从测试脚本开始定位并滚动目标行到手机确认，含约 320 毫秒的手势准备时间。两次均恢复网易云音量 68%、系统音量 38%、原有随机模式、窗口可见状态，结束时前台窗口与起点一致。隐藏主窗用于覆盖后台分支，未通过网易云菜单实际执行收进托盘。

早期缩短控件等待的最小化试验和一次隐藏窗口试验中，曾出现已切歌而回执未确认。保留较长的刷新等待，对点击后暂时不可读的行做有限重读，不重复投递。最终两轮均通过，失败根因尚未在所有环境复现。只有当前队列内可以唯一识别的歌曲支持点播。播放器窗口展开时只读。长队列需滚动多次，可能超过 16 秒定位预算或 22 秒总预算。未覆盖会员限制、不可播歌曲、其他版本或所有 DPI 组合。

## 可重复的隔离检查

在仓库根目录运行，浏览器检查使用已安装的 Edge，队列脚本使用模拟桌面回执，不操作个人音乐。

```powershell
npm run build
npm run typecheck
npm test
dotnet run --project tests/desktop --no-restore
dotnet build tools/probe/media-capabilities --no-restore
node tools/check-queue-transport.mjs
node tools/check-queue.mjs
node tools/check-partial-render.mjs
node tools/check-pwa-ui.mjs .temp/queue-ui/pwa
node tools/check-cloud-transport.mjs
npm run build:cloud
```

协议 51、Node 57、云中继 32、桌面 54、手机通信 12、原控制页 17、布局交互 146 项通过。队列浏览器脚本验证 128 首双向翻页、窗口裁剪、定位、长文本、明暗主题、小屏、只读、重复点击、回执与状态先后、过期选择、断线和重试。真实 .NET 云连接模拟及云构建 dry-run 通过。

本机证据在 `.temp/queue-ui/`，真实播放器日志为 `readback.log`、`min3.log`、`hidden2.log`，预览为 `min-main.png`、`min-list.png`、`selected.png`。浏览器脚本和单测结果见 `browser-final.log`、`transport.log`、`desktop-final.log`、`npm-test.log`。个人队列截图和运行时数据不纳入版本库。
