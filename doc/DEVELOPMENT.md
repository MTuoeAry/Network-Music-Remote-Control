# 开发指南

> 当前正式版为云端 0.4.3，使用/构建安装包见 [INSTALLATION.md](INSTALLATION.md)，当前云端开发与部署见 [CLOUD_MIGRATION.md](CLOUD_MIGRATION.md)。下文 Node/Tunnel 与旧打包说明是历史开发方式，正式版无需运行它们。

面向在本仓库继续开发的工程师。目标：从零把环境跑起来，并知道改代码后该验证什么。

> 首次接手建议先读 [HANDOVER.md](HANDOVER.md) 与 [ARCHITECTURE.md](ARCHITECTURE.md)。

---

## 1. 环境要求

| 依赖 | 版本 | 用途 |
| --- | --- | --- |
| Node.js | ≥ 20（实测 22.23.4） | 后端、协议、PWA、测试脚本 |
| .NET SDK | 8.0.x（实测 8.0.302） | Windows 桌面客户端 |
| Windows | 10 build 19041+ / Windows 11 | SMTC 与媒体键 |
| 音乐播放器 | 网易云音乐 3.1.43 实测通过 | 需登录并播放，才会注册 SMTC 会话 |
| Edge | 任意近期版本 | `tools/shot-pwa.mjs` 的截图与 DOM 核对 |

`better-sqlite3` 需要本地编译产物；若 `npm install` 失败，安装
Visual Studio Build Tools（C++ 工作负载）后重试。

---

## 2. 首次搭建

```bash
npm install
npm run build                 # protocol / server / web
dotnet build apps/desktop     # 桌面端
```

目录职责见 [ARCHITECTURE](ARCHITECTURE.md#2-组成)，源码分布：

```
packages/protocol/src/   消息类型 + 运行时校验（三端共享）
apps/server/src/         hub（连接/鉴权/转发）、store（SQLite）、index（HTTP/WS 入口）
apps/desktop/            AppService（编排）、Net/RelayClient、Players/、Platform/
apps/web/src/            main（入口）、remote（连接与状态）、view（渲染）、storage
apps/server/test/        单元/集成测试 + 端到端验证脚本
tools/                   播放器探测、界面操作、截图
```

---

## 3. 日常命令

| 命令 | 作用 |
| --- | --- |
| `npm run start:server` | **推荐的启动方式**：自动构建、绝对路径、明确报错 |
| `npm run build` | 构建 protocol / server / web |
| `npm run dev:server` | 后端 `--watch` 开发模式（需先 build protocol） |
| `npm run dev:web` | Vite 开发服务器 |
| `npm run typecheck` | 全部 workspace 类型检查 |
| `npm test` | 跑各 workspace 测试 |
| `dotnet run --project apps/desktop` | 启动客户端（需注册令牌，见下） |
| `npm run clean` | 清理构建产物（不删 node_modules） |

启动后端（本机开发）：

```bash
npm run start:server
# 指定端口
npm run start:server -- --port 8899
# 跨网内测：二维码里使用公网地址
npm run start:server -- --public-url https://xxx.trycloudflare.com
# 跳过构建（dist 已就绪时更快）
npm run start:server -- --no-build
```

启动器 `scripts/dev-server.mjs` 的作用与默认值：

| 项 | 默认 | 说明 |
| --- | --- | --- |
| 端口 / 地址 | `8787` / `127.0.0.1` | `--port`、`--host` |
| 二维码基址 | `http://127.0.0.1:8787` | `--public-url`，跨网必须改成公网地址 |
| 注册令牌 | `dev-local-token` | `--token`；传空字符串可禁用注册 |
| 数据库 | `apps/server/data/dev.sqlite` | `--db`，始终解析为绝对路径 |
| 静态资源 | `apps/web/dist` | 自动同源托管 PWA |

> **为什么不用手写环境变量**：`NMRC_WEB_ROOT=/path/My Project/...` 在路径含空格时会被
> shell 拆开，表现为「启动后静默退出」；在 PowerShell 里 `VAR=值 node ...` 本身也不合法。
> 启动器用程序设置环境变量与绝对路径，路径含空格也能直接跑，并会明确提示端口占用、
> 缺少构建产物、依赖未安装等原因。

启动客户端：

```powershell
$env:NMRC_REGISTRATION_TOKEN = "dev-local-token"
dotnet run --project apps/desktop
```

凭证写在 `%APPDATA%\Nmrc\config.json`。删除该文件即可重新注册。
**修改了后端地址或要换设备身份时，删掉它最省事。**

---

## 4. 测试

```bash
# 协议：36 项
npm run test --workspace=@nmrc/protocol

# 后端：38 项（先编译测试目标）
npx tsc -p apps/server/tsconfig.test.json
cd apps/server && node --test "dist-test/test/**/*.test.js"
```

端到端脚本（需真实客户端在线 + 一次性绑定码）：

| 脚本 | 用途 |
| --- | --- |
| `verify-real-client.mjs <码>` | 同机全链路（绑定/状态/指令/封面） |
| `verify-tunnel.mjs <域名> <码>` | 经公网隧道的链路 |
| `verify-play-pause.mjs <码> [ws地址]` | `play`/`pause` 精确语义（含重复下发不反向） |
| `stability-test.mjs <域名\|ws地址> <码> [次数]` | 每类指令 N 次的 1 秒达标率 |

**绑定码一次性、5 分钟有效**，每个脚本跑一次要重新生成
（客户端「设备管理」→「生成二维码」）。

---

## 5. 调试手段

| 手段 | 用法 |
| --- | --- |
| 客户端日志 | `%TEMP%\nmrc-logs\desktop.log`，记录状态上报、指令执行、封面传输 |
| 健康检查 | `curl http://127.0.0.1:8787/api/health` |
| SMTC 现状 | `powershell -File tools/probe/smtc-probe.ps1`（只读） |
| 系统音量 | `powershell -File tools/probe/volume-read.ps1` |
| 点客户端按钮 | `tools/probe/click-client.ps1 -ButtonName "生成二维码"` |
| 读界面文本 | `tools/probe/read-client-text.ps1`（**比截图识别可靠**） |
| 视口与 DOM 核对 | `node tools/shot-pwa.mjs <url> <输出目录> [绑定码]` |
| 浏览器控制台 | Edge DevTools；`RemoteClient` 无日志输出，断点看 `state` |

排查顺序建议：`/api/health` → 客户端日志是否在报 → 服务端是否收到 `desktop.hello`
→ 绑定码是否过期 → 播放器是否在注册 SMTC。

---

## 6. 新增播放器适配器

1. 新建 `apps/desktop/Players/XxxPlayerAdapter.cs`，实现 `IPlayerAdapter`。
2. 能力按**实测**填写，不要默认全 `true`：
   `capabilities` 直接决定手机端渲染哪些控件。
3. 用 `tools/probe/` 先确认目标播放器是否注册 SMTC 会话；注册了优先复用
   `SmtcPlayerAdapter`，不要为它单写代码。
4. 在 `AppService` 构造处替换/注册适配器。
5. 实测清单：播放/暂停、切歌、音量、封面、进度、模式；把结果写入 `doc/TESTING.md`。

---

## 7. 修改协议

`packages/protocol` 是三端契约，改动必须成套：

- [ ] `src/types.ts`：消息结构与常量
- [ ] `src/validate.ts`：客户端消息与服务端消息的运行时校验
- [ ] 后端：`apps/server/src/hub.ts` 处理分支
- [ ] 桌面端：`Net/RelayClient.cs` 的 `MessageTypes` 与 `AppService` 分支
- [ ] 移动端：`apps/web/src/remote.ts` 处理分支
- [ ] 测试：协议单测 + `hub.test.ts` + 必要的端到端脚本
- [ ] 破坏性变更时提升 `PROTOCOL_VERSION`，并在 `doc/API.md` 记录

> 校验层是安全边界：新增字段要同时加长度/取值约束，禁止「先放过再判断」。

---

## 8. 编码约定

| 约定 | 说明 |
| --- | --- |
| 不做乐观更新 | 手机端只有收到 `state.update` 才改播放数据；等待态由 `pending` 表达 |
| 不造假数据 | 播放器不支持的能力不渲染，缺失字段不占位 |
| 能力动态上报 | 从播放器接口读能力标志，不写死 |
| 错误要能解释 | `CommandResult.error` 用用户可读中文；失败不伪装成功 |
| 后端不信任输入 | 所有消息过 `parseClientMessage`；参数范围在协议层约束 |
| 日志不泄密 | 不打印令牌、绑定码明文 |
| 中文注释 | 关键决策写「为什么」，不复述代码 |

---

## 9. 提交与推送

```bash
git add -A
git commit -F <消息文件>        # 用文件传消息，避免 shell 转义
GIT_SSH_COMMAND="ssh -o BatchMode=yes" git push
```

- 提交信息用中文，说明「改了什么 + 为什么 + 怎么验证」。
- 远程为私有仓库 `MTuoeAry/Network-Music-Remote-Control`，走 SSH over 443
  （本机代理对 `github.com:443` 返回 502）。
- 涉及行为或验收状态的变化，同步更新 `doc/TESTING.md` 与 `doc/ROADMAP.md`。

---

## 10. 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 注册返回 403 `REGISTRATION_DISABLED` | 服务端未设 `NMRC_REGISTRATION_TOKEN` |
| 注册 401 | 客户端环境变量与服务端令牌不一致 |
| 绑定二维码不可用 | 当前码不按时间过期；使用一次或电脑重新生成后失效，请生成新码 |
| 手机一直「正在重连」 | 反代未转发 `Upgrade`，或 `proxy_read_timeout` 小于 25 秒心跳 |
| 长测约 50 秒后全部超时 | 客户端未回应 `ping`；服务端 50 秒无消息即断开（测试脚本已内置 pong） |
| 手机状态不动，但电脑在播 | 检查是否刚重启过客户端；服务端需在重新握手时清空该设备状态缓存（已在 `hub.ts` 修复） |
| 封面 404 | 播放器返回复合 MIME 或封面未上传；看客户端日志 `UploadCover` |
| 切歌后状态迟迟不变 | 播放器响应慢（实测可达 2 秒以上），复查窗口约 2.5 秒；属播放器限制 |
| `pause` 反而开始播放 | 历史缺陷：曾用切换键实现；现已改用 SMTC `TryPauseAsync`。若复现请回归测试 |
| cloudflared 报 429 | 免注册隧道限流，等一段时间或改用自有域名 |
| PowerShell 脚本文本乱码 | Windows PowerShell 5.1 对非 ASCII 脚本解析差；脚本内注释与输出保持 ASCII |
| `Add-Type` 被安全策略拦截 | 把内联 C# 写成独立 `.ps1`/`.cs` 再执行 |

---

## 11. 打包分发

```bash
npm run package:desktop
```

产物：`artifacts/desktop-win-x64/Nmrc.Desktop.exe`（自包含单文件，约 184 MB，
目标机无需安装 .NET 运行时；Win10 19041+ / Win11 x64）。

| 项 | 说明 |
| --- | --- |
| 打包方式 | `dotnet publish -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true` |
| 产物目录 | `artifacts/`（已在 `.gitignore`，可重复生成） |
| 首次运行 | 需设置 `NMRC_REGISTRATION_TOKEN` 完成注册；凭证写入 `%APPDATA%\Nmrc\config.json` |
| 免运行时 | 自包含；若改 `--self-contained false` 则体积可降到几 MB，但要求目标机装 .NET 8 Desktop Runtime |
| 安装包 | 尚未制作（MSIX/Inno Setup 需要**代码签名证书**，属产品决策） |
| SmartScreen | 未签名 exe 首次运行会有「未知发布者」提示，正式分发前应签名 |

压缩分发：

```powershell
Compress-Archive -Path artifacts/desktop-win-x64/* -DestinationPath artifacts/Nmrc-Desktop-0.1.0-win-x64.zip -Force
```

> 客户端与后端应同版本发布；`PROTOCOL_VERSION` 变更时必须同步升级，
> 否则服务端会以 `PROTOCOL_MISMATCH` 拒绝连接。

**已验证**：发布版 exe 可独立启动，成功连接后端、上报状态并上传封面
（客户端日志 `SyncCurrentStateAsync sent=True`）。

---

## 12. 验证纪律

- 验收以真实运行结果为准：记录环境、步骤、结果、证据位置。
- 区分「已实现 / 已验证 / 待验证 / 暂不支持」，不要用未验证的推断替代实测。
- 播放器侧限制（如 SMTC 回写节奏）如实记录，不用提前返回状态去凑指标。
- 长时间测试前先确认心跳、绑定码有效期与隧道稳定性。

## 13. 客户端内更新与诊断（2026-12-08）

修改 `apps/desktop/Nmrc.Desktop.csproj` 中的三段版本后运行 `npm run package:desktop:update`。
生成 `artifacts/desktop-release/<version>/Nmrc.Desktop.exe`、版本元数据与 `latest.json`；已有版本不可覆盖。
此命令只准备本机更新包，不推送远程或正式分发。常规 `package:desktop` 仍用于首次安装。

客户端「设置 → 检查更新 → 安装并重启」通过已注册设备鉴权下载，校验后正常退出，由无窗口辅助进程原子替换。
新版启动检查失败时恢复旧文件并重新打开；结果保存在 `%LOCALAPPDATA%\Nmrc\updates\last-result.json`。
仅支持可写目录中的自包含单文件版；不会清理 `%APPDATA%\Nmrc\config.json` 或手机授权。
设置页显示真实 exe 版本、最近连接与可复制诊断（不含令牌/绑定码），并提供正常退出与手动清理空白切换预览。

本地 `Nmrc.Desktop.exe --exit` 使用同用户、同会话命名管道退出现有客户端；更新辅助模式 `--apply-update` 不创建主窗口。
命名管道只支持 `exit/activate/version`，不接受任意命令。重复启动仅激活已有窗口。
旧版首次升级仍可用 `scripts/apply-local-recovery-update.ps1 -DesktopOnly`，先从托盘退出不支持管道的旧版。
只重载 SYSTEM 后端时使用 `scripts/restart-local-server.ps1`（管理员权限）；普通客户端更新不需要管理员。

定向验证：`dotnet run --project tests/desktop` 检查替换、坏包拒绝、启动失败回滚和连接故障说明；
先构建前端及该检查项目，再运行 `node tools/check-scanner.mjs` 验证相机资源释放、权限拒绝和真实二维码图片识别。
运行浏览器检查前使用 Node 22，以匹配 SQLite 原生依赖。

### 13.1 0.1.6 日常维护补充

- 配置：`ClientConfig.Load()` 校验必需字段、WebSocket 地址和完整设备身份；已有主配置时建立有效备份。
  主文件损坏/丢失优先恢复已注册备份；不能确认身份时明确停止，不静默重新注册。
  保存先写同目录临时文件并刷盘，再原子替换；首次注册先写已注册备份，避免中断后使用旧未注册配置。
  手动重置身份须明确备份并处理主配置及 `.bak` 两份，**仅删除主文件会恢复原身份**。
- 更新：检查最多 15 秒，下载总计 10 分钟、连续 30 秒无数据则超时；检查/下载可取消，安装交接后不可取消。
  启动后和检查更新时回收已完成或超过一天的识别工作目录；活动任务持排他锁，未知文件与外部/链接路径保留。
  新安装器成功确认启动后保留本次 `.previous-<GUID>`，回收更旧的识别副本。
  **旧 0.1.5 辅助程序执行首次迁移仍用旧规则**，当次工作目录等超过一天再回收，旧回滚副本等下次新安装器成功后归并。
- PWA：已有活动 Service Worker 的导航，2 秒先显示可用缓存，8 秒中止挂起请求；无缓存则显示明确重试页。
  从未安装 SW 的真正首次访问不能由它接管。缓存外壳只保存 HTML 与其入口 JS/CSS，不保存 API/manifest/播放状态。
  控制页 `createMainView().update()` 原位同步，倒计时以桌面端真实剩余值刷新，不自行推算播放状态。
- 新增检查：`node tools/check-shell-timeout.mjs`、`node tools/check-partial-render.mjs`；后者需要已构建的后端/前端。
  `dotnet run --project tests/desktop` 现含配置恢复与更新取消/清理检查，全部在独立临时目录与本地测试服务执行。
