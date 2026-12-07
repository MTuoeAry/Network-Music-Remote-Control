# 测试与实测记录

本文件记录**实际执行过**的验证及其结果。严格区分「已验证 / 待验证 / 暂不支持 / 未完成」。
未实际执行的测试不得写入本文件。

---

## 第 0 阶段：核心技术验证

### 0.1 环境基线

| 项 | 值 |
| --- | --- |
| 操作系统 | Windows 11，Build 10.0.26100.9457 |
| 探测进程会话 | Session 1（交互桌面会话，非服务会话） |
| 音频设备 | NVIDIA High Definition Audio、Realtek Audio，状态均为 OK |
| Node.js | v22.23.4 / npm 10.9.9 |
| Git | 2.55.0.windows.3 |
| .NET SDK | **未安装** |
| 目标播放器 | 网易云音乐 3.1.44.205670（64 位），`D:\Soft\CloudMusic\cloudmusic.exe` |
| QQ 音乐 | 未安装（经项目所有者确认本轮不安装） |

### 0.2 网易云音乐接口探测（已验证）

**探测方式**：只读 PowerShell 脚本调用 WinRT `GlobalSystemMediaTransportControlsSessionManager`；
UI 自动化（System.Windows.Automation）遍历控件树；`Get-NetTCPConnection` 扫描进程监听端口。

**结果**：

| 探测项 | 结果 | 证据 |
| --- | --- | --- |
| 进程架构 | **CEF（Chromium 内核）** | 窗口类链：`OrpheusBrowserHost` → `CefBrowserWindow` → `Chrome_WidgetWin_0` → `Chrome_RenderWidgetHostHWND` |
| UI 自动化控件树 | **完全不可用**，整窗仅 5 个节点，无任何可操作控件（无按钮、无文本） | `tools/probe/uia-explore.ps1` 输出 `NODES_VISITED=5` |
| 本地 API 监听端口 | **无**。3.1.44 不监听任何 TCP 端口 | `Get-NetTCPConnection -State Listen` 按进程过滤结果为空 |
| SMTC 会话（未播放时） | 无当前会话 | `smtc-probe.ps1` 输出 `RESULT=NO_CURRENT_SESSION` |
| SMTC Manager 可用性 | **可用**，本机 SMTC 机制正常 | `env-diag.ps1` 输出 `MANAGER_OK=True` |

**结论**：网易云音乐 3.1.44 不提供任何可编程控制接口（无本地 API、无 UI 自动化控件）。
唯一可能的自动化通道是 **Windows SMTC（全局媒体会话）** 与**全局媒体键注入**。

**待验证（关键阻塞项）**：网易云在**已登录且正在播放**时是否向 SMTC 注册会话，
以及会话能否读出歌名 / 歌手 / 专辑 / 封面 / 播放状态 / 播放进度，
并响应播放、暂停、上一首、下一首指令。

> 本轮实测时网易云处于未登录、无播放列表的状态，媒体键注入（PlayPause、Next）未产生任何会话。
> 这**不能**判定为 SMTC 不支持，只能判定为「未播放时不注册会话」——属待验证，不属暂不支持。

### 0.3 PowerShell 调用 WinRT 的技术要点（已验证）

- `GetSessions()` 返回 `System.__ComObject`，**PowerShell 无法将其投影为可枚举集合**，
  `@($sessions).Count` 恒为 0，`InvokeMember('Size')` 抛 `NullReferenceException`。
- 可行方案：使用 `GetCurrentSession()` 获取当前会话，规避集合枚举。
  对本产品场景足够（首版聚焦当前播放器），多播放器枚举需在正式客户端中用 C# 处理。
- `IAsyncOperation<T>` 需经 `System.WindowsRuntimeSystemExtensions.AsTask` 桥接后同步等待。
- 参考实现见 `tools/probe/smtc-probe.ps1`。

### 0.4 全局媒体键注入（已验证可发送，响应待验证）

`tools/probe/media-key.ps1` 通过 `keybd_event` 注入
`VK_MEDIA_PLAY_PAUSE` / `VK_MEDIA_NEXT_TRACK` / `VK_MEDIA_PREV_TRACK` /
`VK_VOLUME_UP` / `VK_VOLUME_DOWN` / `VK_VOLUME_MUTE`。
注入调用成功（`SENT_KEY=PlayPause`），但因网易云未在播放，**未观察到播放器响应**。

### 0.5 SMTC 探测链路对照实验（未完成）

目的：排除「探测脚本本身有缺陷」的可能——用一个已知支持 SMTC 的来源验证脚本能读出会话。

- 编写了 `tools/probe/smtc-control.html`（注册 MediaSession 元数据与指令处理器的对照页）。
- 已用 Edge 打开该页面，但 UI 自动化未能定位页面内的「播放」按钮
  （`RESULT=BUTTON_NOT_FOUND`），实验**中断，未得出结论**。
- 后续应改用更可靠的方式触发（如直接向浏览器发送键盘快捷键，或人工点击后运行探测）。

### 0.6 跨网络控制验证（未开始）

未执行。需项目所有者提供手机蜂窝网配合，且需确定中转方案（临时隧道或自有服务）。

---

## 已知风险与应对方向

| 风险 | 当前判断 | 应对方向 |
| --- | --- | --- |
| 网易云不注册 SMTC 会话 | 待验证（阻塞项） | 退化为「仅控制 Windows 系统媒体键 + 无法读取曲目信息」；需评估是否有其他读取途径 |
| 播放器独立音量不可控 | 高概率不支持 | 按需求首版默认控制 **Windows 系统主音量**并在界面明确提示 |
| 播放进度 / 播放模式不可读 | 高概率不支持 | 依赖 SMTC `IsPlaybackPositionEnabled` 等能力标志动态降级界面 |
| 网易云 CEF 架构无控件可抓 | 已验证 | 不再投入 UIA 方向；正式客户端直接走 SMTC + 媒体键 |
| 多播放器枚举在 PowerShell 不可行 | 已验证 | 正式客户端用 C#/.NET 实现 |

## 状态汇总

| 能力 | 状态 |
| --- | --- |
| Git 仓库与工程基线 | 已完成 |
| 网易云进程 / 架构 / 端口 / UIA 探测 | 已验证 |
| SMTC Manager 本机可用性 | 已验证 |
| 网易云 SMTC 会话与元数据读取 | **待验证（阻塞）** |
| 网易云播放 / 暂停 / 切歌控制 | **待验证（阻塞）** |
| 音量控制（系统主音量） | 待验证 |
| 封面读取 | 待验证 |
| SMTC 探测链路对照实验 | 未完成 |
| 跨网络控制 | 未开始 |
| 技术选型 | 未确定 |
