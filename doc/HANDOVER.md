# 项目交接文档

> 面向接手开发的 AI / 工程师。写于 2026-12-07，第 1 阶段进行中。
> 目标：看完本文即可独立继续开发，无需重读全部历史对话。

---

## 1. 一分钟了解项目

**做什么**：手机扫码控制电脑上的音乐播放。手机端是网页 PWA（无需装 App），
电脑端是 Windows 客户端，中间经中转后端转发指令与状态。

**核心约束（不可妥协的产品底线）**

| 底线 | 含义 |
| --- | --- |
| 免公网 IP / 免自部署 | 桌面端**主动出站**连后端，用户无需端口映射、VPN |
| 免注册扫码 | 扫码即用，不需账号 |
| 严禁乐观更新 | 状态以**桌面端实机读取**为唯一事实来源；手机端不得本地改状态 |
| 严禁造假数据 | 播放器不支持的能力（如进度）界面直接不渲染，不以假数据占位 |
| 安全隔离 | 凭证不硬编码、指令白名单、授权可即时撤销 |

**当前阶段**：第 1 阶段核心闭环 —— **同机回环与跨网链路均已实测通过**。

---

## 2. 技术栈（已确定，勿重新选型）

| 模块 | 技术 | 路径 |
| --- | --- | --- |
| 协议 | TypeScript（跨端共享，含运行时校验） | `packages/protocol` |
| 后端 | Node.js + TypeScript + `ws` + SQLite | `apps/server` |
| 桌面端 | C# / .NET 8 WPF（Windows 10 19041+） | `apps/desktop` |
| 移动端 | Vite + TypeScript PWA（无框架） | `apps/web` |
| 工具 | PowerShell / Node 脚本 | `tools/` |

**Monorepo**：npm workspaces。`npm install` 在仓库根目录执行。

---

## 3. 立即上手

### 3.1 环境准备

```bash
npm install                      # 根目录，安装全部 workspace
npm run build                    # 构建 protocol / server / web
```

需要：Node 22+、.NET SDK 8.0.x、Windows 10 19041+。

### 3.2 启动后端（开发）

```bash
npm run build                    # 首次需要
npm run start:server             # 推荐方式：自动处理路径、端口与报错
```

需要跨网时，二维码里的地址要换成公网地址：

```bash
npm run start:server -- --public-url https://xxx.trycloudflare.com
```

**不要再用** `NMRC_WEB_ROOT=/path/... node dist/index.js` 这种写法：
仓库路径含空格时会被 shell 拆开；PowerShell 下 `VAR=值 node ...` 也不合法。
启动器 `scripts/dev-server.mjs` 用程序设置环境变量与绝对路径，并会明确提示
端口占用、缺少产物、依赖未安装。

> 另外，后端入口自身曾有一个**路径含空格就静默退出**的缺陷：
> 用 `import.meta.url.endsWith(argv[1])` 判断是否直接运行，而 URL 中空格是 `%20`，
> 判断恒为 false，进程以 0 退出且无报错。已改为 `pathToFileURL` 比较，
> 并在启动器加了健康检查兜底（详见 TESTING 1.11）。

启动器参数与默认值：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--port` / `--host` | 8787 / 127.0.0.1 | 监听地址 |
| `--public-url` | `http://127.0.0.1:8787` | 二维码基址，跨网填公网域名 |
| `--token` | `dev-local-token` | 设备注册令牌；传空串禁用注册 |
| `--db` | `apps/server/data/dev.sqlite` | SQLite 路径（绝对化） |
| `--no-build` | 关 | 跳过构建 |

### 3.3 启动桌面端

```powershell
$env:NMRC_REGISTRATION_TOKEN = "dev-local-token"
dotnet run --project apps/desktop
# 或直接运行 bin/Debug/net8.0-windows10.0.19041.0/win-x64/Nmrc.Desktop.exe
```

首次启动会注册设备并把凭证写入 `%APPDATA%\Nmrc\config.json`。
**删除该文件即可重新注册**（调试时常用）。

### 3.4 运行测试

```bash
npm run test --workspace=@nmrc/protocol    # 36 项
npx tsc -p apps/server/tsconfig.test.json  # 编译后端测试
cd apps/server && node --test "dist-test/test/**/*.test.js"   # 37 项
```

### 3.5 真实联调流程（关键）

自动化脚本无法替代真实播放器验证，流程如下：

1. 启动后端与桌面端（网易云音乐需登录并播放）。
2. 用 `tools/probe/click-client.ps1` 点击客户端「设备管理」→「生成二维码」。
3. 用 `tools/probe/read-client-text.ps1` 读出绑定码（**不要靠截图识别**）。
4. 跑验证脚本：

```bash
# 同机验证（后端须在 127.0.0.1:8787）
node apps/server/test/verify-real-client.mjs <绑定码>

# 跨网验证（需先起隧道）
node apps/server/test/verify-tunnel.mjs <隧道域名> <绑定码>

# 稳定性测试（每项 N 次，经隧道）
node apps/server/test/stability-test.mjs <隧道域名> <绑定码> 20

# 稳定性测试（本机直连对照，隔离链路延迟）
node apps/server/test/stability-test.mjs ws://127.0.0.1:8787/ws <绑定码> 20
```

> **绑定码是一次性的**，每个脚本跑一次就要重新生成。有效期 5 分钟。

### 3.6 跨网隧道

```bash
# 免注册临时隧道（cloudflared 已装于 C:\Program Files (x86)\cloudflared\）
cloudflared tunnel --url http://127.0.0.1:8787 --protocol http2 --no-autoupdate
```

**必须加 `--protocol http2`**：本机网络对 QUIC（UDP）不稳定，
默认协议会出现 `failed to accept QUIC stream: timeout` 断连。

拿到域名后**重启后端**并把 `NMRC_PUBLIC_BASE_URL` 改为该域名。

---

## 4. 架构要点

### 4.1 数据流

```
手机 PWA ──WSS──> 后端 <──WSS── 桌面客户端
                      │
                 SQLite（设备/绑定）
```

- 桌面端**主动出站**连接，这是免公网 IP 的关键。
- 后端只做鉴权、绑定、转发，**不保存播放状态**（内存缓存最近一帧）。
- 指令路径：手机 → 后端 → 桌面端执行 → 桌面端读实机 → 上报 → 后端 → 手机。

### 4.2 关键设计决策（勿轻易改动）

| 决策 | 原因 |
| --- | --- |
| 状态由桌面端单向上报 | 保证「手机收到的状态 = 实机状态」，杜绝乐观更新 |
| 能力标志随状态上报 | 播放器不支持的能力（如进度）移动端据此**不渲染控件** |
| 指令执行后多次复查状态 | 播放器响应有延迟（切歌实测 >2 秒），读一次会拿到旧值 |
| `mobile.state.request` 协议 | 移动端连接后需主动拿基准状态，否则只能被动等变化 |
| 服务端 `seq` 仅丢弃更小值 | 指令后同 seq 的状态必须转发，否则手机看不到变化 |
| 桌面端重新握手时清空状态缓存 | 客户端重启后 `seq` 从 0 计数，旧缓存的高 `seq` 会把新状态全部丢弃，导致手机状态永久冻结（已实测复现并修复） |
| `error` 字段允许 `null` | 桌面端成功时序列化为 null，曾导致结果无法回传 |
| 封面 MIME 规范化 | 网易云返回 `image/jpeg,image/jpe,image/jpg`，白名单会拒 |
| 指令白名单 | 未识别指令一律拒绝，不做「尽力执行」 |
| 服务端同源托管 PWA | 隧道只需暴露一个端口 |

### 4.3 播放器适配器

`apps/desktop/Players/IPlayerAdapter.cs` 定义统一接口。
**新增播放器只需实现该接口**，核心系统无需改动。

已实现：`SmtcPlayerAdapter`（基于 Windows SMTC + 全局媒体键）。
**不要为单个播放器写专用代码**——先看它是否注册了 SMTC 会话。

---

## 5. 已验证结论（勿重复验证）

详见 `doc/TESTING.md`，此处只列结论。

### 5.1 网易云音乐 3.1.43.205627

| 能力 | 状态 |
| --- | --- |
| SMTC 会话 | **播放时正常注册**，歌名/歌手/封面/播放状态可读 |
| 播放 / 暂停 / 上一首 / 下一首 | **可用**（全局媒体键注入实测生效） |
| 封面缩略图 | **可取**（约 2-5 KB） |
| 播放进度 | **不支持**（`IsPlaybackPositionEnabled=False`）→ 界面不渲染进度条 |
| 播放模式（随机/循环） | **不支持** → 界面不提供入口 |
| 专辑信息 | **未上报** → 界面容忍缺失 |
| 播放器独立音量 | **不可控** → 首版控制 **Windows 系统主音量**，界面明确提示 |
| 本地端口 20017 | **是内部 IPC**，不可用作控制通道（已排除） |

### 5.2 端到端实测

| 项 | 结果 |
| --- | --- |
| 同机回环全链路 | 通过，指令到实机状态 **71 ms** |
| 跨网（cloudflared 隧道） | 通过，指令到实机状态 **672 ms**（达标 1 秒目标） |
| 移动端三视口 | iPhone 390×844 深/浅、Android 360×640 均通过 |
| 能力降级 | 移动端确认无进度条、无播放模式按钮 |
| 解绑后拒绝 | 返回 `BINDING_REVOKED` |
| 路径穿越防护 | `/../../package.json` 返回 SPA index.html，未泄露文件 |
| 20 次稳定性（本机直连，精确指令） | 暂停 **20/20**（avg 36 ms）、切歌 **20/20**（avg 154 ms）、音量 **20/20**（avg 72 ms） |
| 20 次稳定性（跨境隧道，精确指令） | 暂停 **20/20**（avg 436 ms）、切歌 **20/20**（avg 666 ms）、音量 **20/20**（avg 538 ms，max 994 ms） |
| 早期口径（`playPause` 切换键） | 本机暂停 15/20、隧道暂停 14/20 —— 慢在媒体键处理，已废弃，见 TESTING 1.3 的更正 |
| play/pause 精确语义 | 通过：重复下发不反向；暂停态 play 72 ms、播放态 pause 1157 ms |
| 客户端重启后状态一致性 | 通过：`seq` 606 → 1 重置后仍持续上报（修复前会永久冻结） |
| 断线重连与会话恢复 | 通过：后端中断 12 秒后客户端约 10 秒重连；原令牌 `mobile.hello` 免重扫 |
| 200–280 ms RTT 弱网 | 切歌 19/20、音量 20/20 达标；暂停 16/20，**与链路无关**（播放器回写节奏） |
| 90 秒长断网 | 通过：约 3.5 秒重连，令牌恢复会话（seq 1525） |

---

## 6. 未完成 / 待办

### 6.1 高优先级（验收必需）

| # | 任务 | 说明 |
| --- | --- | --- |
| 1 | **稳定性复测（真机 + 境内中继）** | 脚本已达标：本机与跨境隧道均 20/20（暂停 36/436 ms）。早期「暂停 15/20、播放器限制」的判断已更正——当时用 `playPause` 切换键，慢在媒体键处理。下一步用手机在境内稳定中继复测，确认音量 max 994 ms 的余量 |
| 2 | **真机浏览器验证** | iOS Safari / Android 浏览器、添加到主屏幕、微信内扫码引导 |
| 3 | 手机蜂窝网真机跨网 | 当前跨网验证是脚本经公网域名访问，未用真实手机蜂窝网 |

### 6.2 中优先级

| # | 任务 | 说明 |
| --- | --- | --- |
| 4 | 补文档 | 已完成：`DEVELOPMENT.md`、`ARCHITECTURE.md`、`API.md`、`DEPLOYMENT.md` |
| 5 | 断线重连压测 | 短时中断（12 秒）已验证；分钟级长断网与弱网抖动未验证 |
| 6 | QQ 音乐兼容性 | 项目所有者确认本轮不装，顺延 |
| 7 | 生产部署 | 正式环境需自有域名 + 备案服务，不能依赖临时隧道 |
| 8 | 打包分发 | 已可生成自包含单文件 exe（`npm run package:desktop`，实测可运行）；安装包与代码签名未做 |

### 6.3 已知限制

- 临时隧道无可用性保证；Cloudflare quick tunnel 有 429 限流，频繁重启会被拒。
- 客户端封面占位：**已修复**——桌面端「服务状态」页现显示真实封面（TESTING 1.9.2）。
- 稳定性测试脚本依赖绑定码，隧道断开后需重新生成凭证。

---

## 7. 踩坑记录（省时间）

| 坑 | 解决 |
| --- | --- |
| 启用 WinForms（托盘）后与 WPF 命名空间冲突（`Application`/`MessageBox`/`Brush`/`Clipboard`/`Button`） | 关闭 `ImplicitUsings`，对 WPF 类型显式别名 |
| `Add-Type` 内联 .NET 代码被安全策略拦截 | 写成独立 `.ps1` 文件再执行 |
| PowerShell 5.1 解析非 ASCII 脚本出错 | 脚本注释与输出统一用 ASCII |
| 测试脚本 `wait` 未遵守起始位置 | 旧消息会命中新等待，导致取到过期基准；已统一修复 |
| `expect` 闭包引用可变变量 | 回调执行时变量已更新，条件永不成立；改为捕获快照副本 |
| 客户端只在状态**变化**时上报 | 静止时移动端拿不到基准，故新增 `mobile.state.request` |
| 测试脚本不回应 `ping` | 服务端 25 s 心跳、50 s 未回 `pong` 即断开；长测必然断线，曾被误判为「隧道断连」。四个测试脚本已补 `pong` |
| 暂停耗时三档离散（45/650/1170 ms） | **已更正**：那是 `playPause` 切换键的路径（媒体键 → 播放器内部处理）。改用精确 `pause` / `play` 后本机 36 ms、隧道 436 ms。界面已改为按状态下发 play/pause |
| 用「切换键」测出来的延迟不能归因给播放器 | 必须区分 `playPause`（媒体键，慢）与 `play`/`pause`（SMTC 精确接口，快）；稳定性脚本与界面均已统一为精确指令 |
| quick tunnel 不可用于验收 | 边缘节点在 LAX，RTT 300–400 ms；本轮 `/api/health` 3.26 s、WS 帧约 50 s 后丢失，并有 429 限流 |
| 仓库路径含空格时后端静默退出（退出码 0、无报错） | 入口用 `import.meta.url.endsWith(argv[1])`，URL 中空格被编码成 `%20` 导致判断恒 false；改用 `pathToFileURL` 比较，启动器加 `/api/health` 就绪探测 |
| PowerShell 下 `NMRC_PORT=… node …` 不生效 | 用 `npm run start:server -- --port …`，由启动器设置环境，避免 shell 语法差异 |
| 隧道 QUIC 断连 | 加 `--protocol http2` |

---

## 8. 工具脚本速查

| 脚本 | 用途 |
| --- | --- |
| `tools/probe/smtc-probe.ps1` | 读当前 SMTC 会话与元数据 |
| `tools/probe/volume-read.ps1` | 读系统主音量与静音状态 |
| `tools/probe/focus-window.ps1` | 把客户端窗口调到前台 |
| `tools/probe/click-client.ps1 -ButtonName "生成二维码"` | 点击客户端按钮（UIA） |
| `tools/probe/read-client-text.ps1` | **读出界面所有文本**（含绑定码，比截图可靠） |
| `tools/probe/resize-window.ps1` | 调整窗口尺寸 |
| `tools/probe/screenshot.ps1 -Out <路径>` | 全屏截图 |
| `tools/shot-pwa.mjs <url> <输出目录>` | PWA 多视口截图 + DOM 核对 |

客户端诊断日志：`%TEMP%\nmrc-logs\desktop.log`（记录状态上报、指令执行、封面上传）。

---

## 9. 提交与推送

```bash
git add -A
git commit -F <消息文件>     # 消息用文件传，避免 shell 转义问题
GIT_SSH_COMMAND="ssh -o BatchMode=yes" git push
```

远程：`git@github.com:MTuoeAry/Network-Music-Remote-Control.git`（私有，SSH over 443）。
提交信息用中文，说明「改了什么 + 为什么 + 怎么验证」。

---

## 10. 文档导航

| 文档 | 内容 |
| --- | --- |
| `doc/跨网络电脑音乐遥控器——完整产品开发需求.md` | **需求与验收标准**（最高优先级） |
| `doc/项目开发与工程管理要求.md` | 工程规范、Git 与文档要求 |
| `doc/项目补充要求.md` | 补充约束 |
| `doc/ROADMAP.md` | 当前阶段、下一项任务、人工配合清单 |
| `doc/TESTING.md` | **全部实测记录**（第 0 阶段探测 + 第 1 阶段端到端与稳定性） |
| `doc/PROGRESS.md` | 进度快照：功能矩阵、实测数据、验收差距、阻塞项（交接优先看这个） |
| `doc/ARCHITECTURE.md` | 架构、数据模型、关键流程、一致性规则 |
| `doc/API.md` | HTTP 接口、WebSocket 协议、错误码、校验规则 |
| `doc/DEVELOPMENT.md` | 环境、命令、调试、扩展播放器、改协议清单 |
| `doc/DEPLOYMENT.md` | 生产部署（域名/备案/反代/systemd/备份/验收） |
| `doc/DESIGN.md` | 视觉与交互规范（配色、排版、状态、动效、禁止事项） |
| `AGENTS.md` | Agent 接手指南与权限边界 |

---

## 11. 接手第一步建议

1. 读 `doc/ROADMAP.md` 确认当前阶段与待办。
2. 按 3.2 / 3.3 启动后端与桌面端，跑一遍 3.5 的同机验证，确认环境正常。
3. 优先做 **6.1 的第 1 项**：用手机在境内稳定中继上复跑 20 次稳定性（脚本侧已 20/20）。
4. 需要真机配合时（6.1 第 2、3 项），在 `doc/ROADMAP.md` 的人工配合清单中列出。

**开发纪律**

- 不做乐观更新，不造假数据。
- 播放器不支持的能力走能力检测降级，不写专用绕过。
- 重要改动同步更新 `doc/TESTING.md` 与 `doc/ROADMAP.md`。
- 验收以真实运行结果为准，记录环境、步骤、结果、证据位置。
