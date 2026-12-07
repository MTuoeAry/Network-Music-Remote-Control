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
| Git | 2.36.0.windows.1 |
| .NET SDK | 8.0.302 |
| 目标播放器 | 网易云音乐 3.1.43.205627（64 位），`H:\application\apps\网易云音乐\CloudMusic\cloudmusic.exe` |
| QQ 音乐 | 未安装（经项目所有者确认本轮不安装） |

### 0.2 网易云音乐接口探测（部分结论已被 0.7 修正）

**探测方式**：只读 PowerShell 脚本调用 WinRT `GlobalSystemMediaTransportControlsSessionManager`；
UI 自动化（System.Windows.Automation）遍历控件树；`Get-NetTCPConnection` 扫描进程监听端口。

**首轮结果（网易云未登录、未播放时）**：

| 探测项 | 结果 | 证据 |
| --- | --- | --- |
| 进程架构 | **CEF（Chromium 内核）** | 窗口类链：`OrpheusBrowserHost` → `CefBrowserWindow` → `Chrome_WidgetWin_0` → `Chrome_RenderWidgetHostHWND` |
| UI 自动化控件树 | **完全不可用**，整窗仅 5 个节点，无任何可操作控件（无按钮、无文本） | `tools/probe/uia-explore.ps1` 输出 `NODES_VISITED=5` |
| 本地 API 监听端口 | 首轮记录为「无」——**该结论已被 0.7 推翻**，见下 | 按进程过滤 `Get-NetTCPConnection -State Listen` |
| SMTC 会话（未播放时） | 无当前会话 | `smtc-probe.ps1` 输出 `RESULT=NO_CURRENT_SESSION` |
| SMTC Manager 可用性 | **可用**，本机 SMTC 机制正常 | `env-diag.ps1` 输出 `MANAGER_OK=True` |

**结论**：网易云音乐不提供 UI 自动化控件；**SMTC 与媒体键注入已确认为可行通道**（见 0.7）。
另发现**本地监听端口 127.0.0.1:20017**，可能是比媒体键更稳定的控制通道，待探测。

> 首轮实测时网易云处于未登录、无播放列表状态，媒体键注入未产生任何会话。
> 该状态仅说明「未播放时不注册会话」，不能判定 SMTC 不支持——此判断已在 0.7 得到验证。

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

### 0.7 网易云播放状态下的 SMTC 实测（已验证，解除原阻塞项）

**背景**：0.2 首轮实测时网易云未登录、未播放，导致 SMTC 会话可读性被列为阻塞项。
本轮在网易云**已登录且正在播放**时重跑只读探测。

**环境**：网易云音乐 3.1.43.205627，播放中；探测进程 Session 1。

**结果**（`smtc-probe.ps1` 输出 `RESULT=OK`）：

| 能力 | 结果 | 证据 |
| --- | --- | --- |
| 会话注册 | **已注册** | `AppUserModelId=cloudmusic.exe` |
| 播放状态 | **可读** | `PlaybackStatus=Playing`，`PlaybackType=Music` |
| 歌名 / 歌手 | **可读** | `META_Title=jealous.`、`META_Artist=ford` |
| 封面 | **可取** | `META_HasThumbnail=True` |
| 专辑 / 专辑艺术家 / 曲目号 / 流派 | **未上报（空值）** | 网易云未填充这些字段 |
| 播放 / 暂停 | 可用（随状态变化） | 播放中 `IsPlayEnabled=False`、`IsPauseEnabled=True` |
| 上一首 / 下一首 | **可用** | `IsNextEnabled=True`、`IsPreviousEnabled=True` |
| 播放进度 | **不可用** | `IsPlaybackPositionEnabled=False`，时间轴全为 0 |
| 随机 / 循环 / 倍速 | **不可用** | 三项 Enabled 均为 False |
| 本地监听端口 | **存在** | `127.0.0.1:20017`（PID 21664），TCP 连接成功 |

**结论（对首版的影响）**

1. **原阻塞项解除**：网易云播放时会注册 SMTC 会话，歌名、歌手、封面、播放状态均可读，
   播放 / 暂停 / 切歌能力标志均为可用。首版核心闭环（控制 + 状态显示）具备可行通道。
2. **播放进度不可用**：`IsPlaybackPositionEnabled=False` 且时间轴全 0，
   第二阶段的「进度显示与拖动」需按能力检测动态降级，首版界面不应展示进度条。
3. **播放模式不可切换**：随机 / 循环均未启用，首版不提供该入口。
4. **专辑信息为空**：首版界面需容忍专辑字段缺失，歌手信息可正常展示。
5. **本地端口 127.0.0.1:20017 待探测**：若该端口提供稳定的本地控制接口，
   可能优于媒体键注入（后者依赖全局焦点与按键注入，稳定性与可控性较差）。
   该端口协议与可用接口**尚未探测**，列为下一项任务。

**待验证**：媒体键注入（`media-key.ps1`）对正在播放的网易云的实际控制响应；
封面缩略图的实际读取与传输体积；127.0.0.1:20017 的协议与接口。

**脚本缺陷记录**：`smtc-probe.ps1` 末行输出 `RESULT=OKX`（多出字符 `X`），
不影响数据读取，但正式客户端不应复用该脚本的输出格式。

### 0.8 本地端口 127.0.0.1:20017 探测（已探测，判定为内部 IPC，不作为控制通道）

**背景**：0.7 发现网易云监听 `127.0.0.1:20017`，首轮曾记录「无本地端口」。
本轮探测其协议与可用接口，评估是否可作为比媒体键注入更稳定的控制通道。

**归属进程**：主进程 `cloudmusic.exe`，启动参数 `--orpheus-startup=autorun`。

**探测方式与结果**

| 探测 | 结果 |
| --- | --- |
| TCP 连接 | 成功 |
| HTTP `GET /` | `404 Not Found`，仅含 `Connection: close`，**无 Server 头** |
| HTTP `POST /` / `OPTIONS /` / 自定义 `Host` | 同样 `404 Not Found` |
| `/favicon.ico` | `404 Not Found` |
| `/status`、`/api`、`/player`、`/play`、`/pause`、`/next`、`/prev`、`/volume`、`/info`、`/song`、`/current`、`/state`、`/control`、`/cmd`、`/health`、`/ping`、`/version`、`/lyric`、`/search`、`/playlist`、`/json/version` 等 27 个常见路径 | **全部无响应（超时挂起）** |
| 空连接（等待服务端横幅） | 无响应（超时） |

**结论：判定为内部 IPC 通道，不作为产品控制通道。**

依据：

1. 仅 `/` 与 `/favicon.ico` 立即返回 404，其余路径一律挂起——不符合对外 HTTP API 的路由特征，
   更像内部组件间通信的固定握手协议。
2. 响应无 `Server` 头、无版本标识、无任何自描述信息。
3. 未发现任何可读状态或可下发指令的端点；无公开文档可依据。
4. 该端口属播放器内部实现，**版本升级即可能变更或消失**，作为产品依赖风险过高。

**对技术选型的影响**：控制通道仍以 **SMTC + 全局媒体键注入** 为主。
不排除后续版本暴露稳定接口的可能，但不应在首版设计中依赖该端口。

### 0.9 播放状态实时变化验证（已验证）

同一会话内多次运行 `smtc-probe.ps1`，歌名由 `jealous.` 变为 `这个冬天不太冷`，
`PlaybackStatus` 均为 `Playing`。**确认 SMTC 可持续反映真实播放状态变化**，
而非静态快照——满足「状态同步」与「收到 Windows 实机真实确认」的前提。

> 该验证是 1 秒内状态回传目标的基础：状态源可信且实时，剩余风险在网络链路与事件机制。

### 0.10 全局媒体键注入实际响应（已验证，控制通道可用）

**背景**：0.4 仅验证「按键可发送」，未验证播放器响应。本轮在网易云**播放状态**下
逐项注入并读取 SMTC / 系统音量确认状态真实变化。

**探测方式**：`media-key.ps1` 注入 → 等待 → `smtc-probe.ps1` / `volume-read.ps1` 读取确认。
分步执行（不在同一进程内连续观测），每步单独确认。

**结果**

| 按键 | 观测对象 | 注入前 | 注入后 | 结论 |
| --- | --- | --- | --- | --- |
| PlayPause | SMTC `PlaybackStatus` | `Playing` | `Paused` | **生效** |
| PlayPause（恢复） | SMTC `PlaybackStatus` | `Paused` | `Playing` | **生效** |
| Next | SMTC `META_Title` | `这个冬天不太冷` | 曲目已切换 | **生效** |
| Previous | SMTC `META_Title` | 切换后曲目 | `这个冬天不太冷` | **生效** |
| VolumeUp | 系统主音量 | 50% | 52% | **生效**（步进 2%） |
| VolumeDown | 系统主音量 | 52% | 50% | **生效** |
| Mute | 系统静音标志 | `False` | `True` | **生效** |
| Mute（取消） | 系统静音标志 | `True` | `False` | **生效** |

**结论**：**全局媒体键注入对网易云 3.1.43 全部核心控制有效**，
与 0.7 的 SMTC 读取能力合并，首版核心闭环（控制 + 状态读取）技术通道**已完全验证可行**。

音量与静音作用对象为 **Windows 系统主音量**（非播放器独立音量），
与需求「第一阶段默认控制 Windows 系统主音量并在界面明确提示」一致。

**新增辅助脚本**

- `tools/probe/volume-read.ps1` + `AudioVolume.cs`：读取系统主音量与静音状态（只读），
  补足 SMTC 不反映系统音量的观测缺口。

**踩坑记录（重要，避免后续重复）**

1. **PowerShell 5.1 读取含中文注释的 `.ps1` 会按 ANSI 解析并破坏语法**，
   表现为离奇的 `ParserError`（如「表达式中包含意外的标记 `}`」）以及输出末尾出现
   游离字符（本机多次观测到 `X`、数字等杂音，`smtc-probe.ps1` 输出 `RESULT=OKX` 亦属此类）。
   **规避方式：探测脚本一律使用纯 ASCII 注释**，或确保以 UTF-8 with BOM 保存。
2. **`$PSScriptRoot` 在 `powershell -File` 调用下可能为空**，需回退到
   `Split-Path -Parent $MyInvocation.MyCommand.Path` 或绝对路径。
3. **COM `out IMMDevice` 封送会导致「指定的 OLE 变量无效」**，
   需改为 `out IntPtr` + `Marshal.GetObjectForIUnknown` 转换。
4. **控制台输出中文可能显示为 `?`**（代码页限制），属显示问题，非数据问题；
   判断状态变化应比较 SMTC 字段值而非肉眼比对中文。

> 曾编写的 `media-key-verify.ps1`（单进程内「注入 + 轮询 + 计时」）因上述编码与作用域问题
> 未能正确工作，已删除。**端到端耗时测量留待第 1 阶段**在真实客户端中实现，
> 届时应避免在 PowerShell 中做高频轮询。

同一会话内两次运行 `smtc-probe.ps1`，歌名由 `jealous.` 变为 `这个冬天不太冷`，
`PlaybackStatus` 均为 `Playing`。**确认 SMTC 可持续反映真实播放状态变化**，
而非静态快照——满足「状态同步」与「收到 Windows 实机真实确认」的前提。

> 该验证是 1 秒内状态回传目标的基础：状态源可信且实时，剩余风险在网络链路与轮询/事件机制。

| 风险 | 当前判断 | 应对方向 |
| --- | --- | --- |
| 网易云不注册 SMTC 会话 | **已排除**（0.7 验证播放时正常注册） | 无需退化方案 |
| 播放进度不可读 / 不可拖动 | **已验证不支持** | 依赖 `IsPlaybackPositionEnabled` 能力标志动态降级界面，首版不展示进度条 |
| 播放模式不可切换 | **已验证不支持** | 首版不提供随机 / 循环入口 |
| 专辑信息未上报 | **已验证为空** | 界面容忍字段缺失，不以假数据填充 |
| 播放器独立音量不可控 | 高概率不支持 | 按需求首版默认控制 **Windows 系统主音量**并在界面明确提示 |
| 媒体键注入稳定性 | **已验证生效** | 控制通道确定为 SMTC + 媒体键；本地端口已判定不可用（0.8） |
| 本地端口 20017 作为控制通道 | **已排除**（0.8 判定为内部 IPC） | 不依赖该端口 |
| 网易云 CEF 架构无控件可抓 | 已验证 | 不再投入 UIA 方向；正式客户端直接走 SMTC + 媒体键 |
| 多播放器枚举在 PowerShell 不可行 | 已验证 | 正式客户端用 C#/.NET 实现 |
| 版本差异导致结论漂移 | 已发生 | 网易云 3.1.43 与 3.1.44 行为可能不同，兼容性结论需标注版本并定期复测 |

---

## 第 1 阶段：端到端实测

### 1.1 真实 Windows 客户端 + 移动端 PWA（已验证）

**环境**：Windows 11；网易云音乐 3.1.43.205627（播放中）；客户端 0.1.0；
后端 Node 22 + SQLite；Edge 浏览器（iPhone 390×844 / Android 360×640 视口模拟）。

**实测结果**

| 环节 | 结果 | 证据 |
| --- | --- | --- |
| 设备注册 | 成功，凭证落盘 `%APPDATA%\Nmrc\config.json` | `POST /api/device/register` |
| 客户端连接后端 | 成功，显示「已连接」 | 客户端界面与状态条 |
| 二维码生成 | 成功，含绑定码与有效期倒计时 | 客户端「设备管理」页截图 |
| 移动端扫码绑定 | 成功 | `mobile.bind` → `bind.success` |
| 状态上报（SMTC） | 成功：播放器 / 歌名 / 歌手 / 封面 / 音量 / 能力全部正确 | 客户端诊断日志 |
| 指令下发与执行 | **成功，端到端 71 ms** | SMTC 实测 `Playing → Paused` |
| 状态回传 | 成功，移动端收到真实状态变化 | 状态更新 `playing → paused` |
| 封面读取 | 成功，200 / `image/jpeg` / 2582 字节 | `GET /api/cover/:id` |
| 能力降级 | 正确：移动端**无进度条、无播放模式按钮**，专辑行不显示 | 视口截图与 DOM 检查 |
| 解绑后拒绝 | 成功，返回 `BINDING_REVOKED` | 安全测试覆盖 |

**移动端视口检查**（`tools/shot-pwa.mjs`，真实 Edge 渲染）

| 视口 | 结果 |
| --- | --- |
| iPhone 390×844 深色 | 通过，元素完整，层级清晰 |
| iPhone 390×844 浅色 | 通过，对比度充足 |
| Android 360×640 深色 | 通过，无裁切溢出 |

DOM 检查确认：`buttons = [上一首, 暂停, 下一首]`、`hasProgress = false`、
`volumeNote = 「音量调节的是 Windows 系统音量」`。

**本轮发现并修复的缺陷**

1. **协议校验拒绝 `error: null`**：桌面端执行成功但移动端收不到 `command.result`。
   修复为允许 null，并补回归测试。
2. **服务端按 `seq <=` 丢弃状态**：指令执行后同 seq 的真实状态被吞掉，
   移动端看不到变化。改为仅丢弃 seq 更小的乱序快照，并补回归测试。
3. **封面 MIME 复合格式**：网易云返回 `image/jpeg,image/jpe,image/jpg`，
   被服务端白名单拒绝导致封面 404。桌面端增加 MIME 规范化。

**未覆盖项（需真机配合）**

- 手机蜂窝网 + 家庭宽带的真实跨网控制（当前为同机回环验证）。
- iOS Safari / Android 浏览器真机、添加到主屏幕、微信内扫码。
- 20 次稳定性测试与 1 秒内回传目标（当前单次实测 71 ms）。

## 状态汇总

| 能力 | 状态 |
| --- | --- |
| Git 仓库与工程基线 | 已完成 |
| 网易云进程 / 架构 / UIA 探测 | 已验证 |
| SMTC Manager 本机可用性 | 已验证 |
| 网易云 SMTC 会话与元数据读取 | **已验证可行**（歌名 / 歌手 / 封面 / 状态） |
| 网易云播放 / 暂停 / 切歌控制 | **已验证生效**（0.10 全部按键实测） |
| 播放进度 / 播放模式 | **已验证暂不支持** |
| 播放状态实时变化 | **已验证**（0.9，歌名随切歌变化） |
| 媒体键注入实际响应 | **已验证生效**（播放暂停 / 切歌 / 音量 / 静音） |
| 系统主音量控制 | **已验证生效**（步进 2%，非播放器独立音量） |
| 本地端口 127.0.0.1:20017 | **已探测：内部 IPC，不可用**（0.8） |
| 音量控制（系统主音量） | 待验证 |
| 封面读取与传输 | 待验证 |
| SMTC 探测链路对照实验 | 未完成（现有实测已可确认脚本可用，优先级降低） |
| 跨网络控制 | 同机回环已验证；真实异网待验证 |
| 技术选型 | **已确定**：C#/.NET 8 WPF + Node/TS + WebSocket + SQLite + PWA |
| 第 1 阶段端到端闭环 | **已验证**（1.1，真实客户端 + PWA，指令 71 ms） |
