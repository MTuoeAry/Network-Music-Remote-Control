# 跨网络电脑音乐遥控器

用手机扫码绑定电脑，在不同网络上控制 Windows 音乐播放并查看当前歌曲。项目计划交付 Windows 客户端、移动网页与 PWA、微信小程序和后端服务。

当前处于**第 1 阶段核心产品闭环**。工程已搭建（Monorepo），真实 Windows 客户端与移动端 PWA 的端到端闭环已实测通过（含跨网链路），真机与稳定性测试待继续。

> **接手开发请先读 [doc/HANDOVER.md](doc/HANDOVER.md)**：技术栈、启动方式、架构要点、
> 已验证结论、待办清单与踩坑记录。

## 当前进展

- **端到端闭环已验证**：真实客户端 + PWA 全链路打通——设备注册、扫码绑定、
  SMTC 状态上报、指令下发与执行、状态回传、封面读取、解绑后拒绝。
- **跨网链路已验证**：经 cloudflared 临时隧道，指令到实机真实状态 **672 ms**（达标 1 秒目标）；
  同机回环 **71 ms**。
- **技术栈已确定**：C#/.NET 8 WPF + Node.js/TypeScript + WebSocket + SQLite + Vite PWA。
- **能力降级已验证**：播放进度、播放模式、专辑信息实测不支持，移动端按能力检测不渲染对应控件。
- **待验证**：20 次稳定性测试（本机已完成但未达标，见下）、真机浏览器与添加到主屏幕、微信内扫码、手机蜂窝网真机跨网。
- **已修复并实测**：`play`/`pause` 精确执行（重复下发不反向）、客户端重启后状态冻结（`seq` 重置）、
  封面地址跟随 `?server=` 覆盖。
- **配套文档已补齐**：[架构](doc/ARCHITECTURE.md)、[接口协议](doc/API.md)、
  [开发指南](doc/DEVELOPMENT.md)、[部署指南](doc/DEPLOYMENT.md)。

详见[测试记录](doc/TESTING.md)与[开发路线图](doc/ROADMAP.md)。
当前进度的完整快照（功能矩阵、实测数据、阻塞项）见[doc/PROGRESS.md](doc/PROGRESS.md)。

## 目录结构

```
.
├── AGENTS.md              Agent 接手指南
├── README.md
├── doc/                   需求、规范、路线图、设计规范与实测记录
├── packages/protocol/     跨端共享协议（消息定义、能力检测、运行时校验）
├── apps/server/           中转后端（绑定、鉴权、指令转发、状态同步）
├── apps/desktop/          Windows 客户端（C#/.NET 8 WPF，SMTC + 媒体键）
├── apps/web/              移动端 PWA
└── tools/probe/           第 0 阶段验证脚本与客户端界面操作脚本
```

## 快速开始

```bash
# 安装依赖并构建
npm install
npm run build

# 启动后端（开发模式，托管 PWA）
NMRC_PORT=8787 \
NMRC_REGISTRATION_TOKEN=dev-local-token \
NMRC_WEB_ROOT=./apps/web/dist \
npm run dev:server

# 启动 Windows 客户端（需设置注册令牌）
set NMRC_REGISTRATION_TOKEN=dev-local-token
dotnet run --project apps/desktop

# 运行测试
npm run test --workspace=@nmrc/protocol
npm run test --workspace=@nmrc/server
```

## 接手项目

- [Agent 接手指南](AGENTS.md)说明接手顺序、开发边界和交接要求。
- [开发路线图](doc/ROADMAP.md)记录当前任务、里程碑、验证状态和交接记录。
- [测试记录](doc/TESTING.md)记录实际执行过的验证及结果。
- [产品需求](doc/跨网络电脑音乐遥控器——完整产品开发需求.md)、[工程规范](doc/项目开发与工程管理要求.md)和[项目补充要求](doc/项目补充要求.md)定义项目范围和开发约定。

## 复现第 0 阶段探测

在 Windows 上用 PowerShell 运行（网易云需处于登录并播放状态）：

```powershell
# 只读读取当前 SMTC 会话与曲目元数据
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\probe\smtc-probe.ps1

# 环境诊断（会话 ID、音频设备、SMTC 可用性）
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\probe\env-diag.ps1

# 注入全局媒体键
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\probe\media-key.ps1 -Key PlayPause
```
