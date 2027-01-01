# Orange Remote

用手机网页/PWA 扫码控制 Windows 上的音乐。供个人及少量朋友使用，以稳定、美观、易安装和低维护为目标；功能够用后进入日常维护。

当前稳定版 **0.5.0**，支持 Windows 10（19041+）/ Windows 11 x64。

**0.5.0** 新增网易云播放队列与点歌、进度拖动、四种播放模式、网易云独立音量，以及同一 Wi-Fi 下自动尝试局域网直连（不可用时自动走云端）；新电脑首次联网自动登记，详见[安装指南](https://orangestar.asia/guide#install)。原配置、手机授权和自动更新方式保留。

- [下载 Windows 安装包](https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/download/v0.5.0/OrangeRemote-Setup-0.5.0.exe)（约 54.9 MiB，自带运行所需组件）
- [打开手机遥控器](https://music.orangestar.asia/) · [安装与更新说明](doc/INSTALLATION.md) · [版本发行页](https://github.com/MTuoeAry/Network-Music-Remote-Control/releases)

按默认选项安装，首次连接成功后用手机扫码，在电脑上核对并允许绑定。每台新电脑自动建立独立身份，无需申请授权文件。已安装的电脑可在设置里直接检查更新。

## 能做什么

播放/暂停、上一首/下一首、Windows 系统音量与静音、歌曲与封面展示、电脑端定时暂停、播放器选择和手机授权管理。手机使用浏览器或主屏幕 PWA，无需原生 App；手机与电脑无需处于同一 Wi-Fi。

当前主要实测组合为 Windows、网易云音乐和 iPhone Safari/PWA。进度拖动、网易云循环模式、应用独立音量、搜索及歌单尚未交付；其他播放器能力以实际检测为准。不传输音乐音频，也不提供远程桌面或任意命令执行。

## 当前进展

- **正式云端已收尾**：PWA ↔ Worker/单个 SQLite Durable Object ↔ Windows 主动出站 WSS，日常不依赖本机 Node、Tunnel、公网 IP 或同一 Wi-Fi。
- **安装与更新**：当前用户自包含安装包、快捷方式、卸载入口；原生更新经 GitHub Releases/云端代理校验下载，失败可恢复。卸载重装保留配置和手机授权。
- **日常功能**：播放/暂停、上下首、系统音量/静音、歌曲与封面、定时暂停、固定/跟随播放器、扫码和授权撤销。实际能力以当前播放器为准。
- **手机授权恢复**：所有者确认正式版 iPhone 主屏幕打开即用。配对码短时一次性，日常长期会话无需反复配对。
- **当前范围**：先保证常用 Windows/网易云/iPhone 的使用，搜索、歌单、循环和进度增强按[短期路线](doc/SHORT_TERM_PLAN.md)后续选择，暂未作为本轮新增功能交付。

详见[测试记录](doc/TESTING.md)与[开发路线图](doc/ROADMAP.md)。
历史性能、播放器限制与旧架构记录不能直接当作当前云端的完整测试结论；最新收尾证据见 TESTING 1.39。

## 目录结构

```
.
├── AGENTS.md              Agent 接手指南
├── README.md
├── doc/                   需求、规范、路线图、设计规范与实测记录
├── packages/protocol/     跨端共享协议（消息定义、能力检测、运行时校验）
├── apps/cloud/            正式 Worker + SQLite Durable Object
├── apps/server/           旧 Node 中转及兼容/回滚实现
├── apps/desktop/          Windows 客户端（C#/.NET 10 WPF，SMTC + 媒体键）
├── apps/web/              移动端 PWA
├── installer/             当前用户 Windows 安装包脚本
└── tools/                 协议、恢复、安装与播放器探针
```

## 本地开发

```powershell
npm ci
# 开发需要 global.json 指定的 .NET 10 SDK；安装用户不需要 SDK。
npm run build:cloud
node scripts/cloud-admin.mjs init-local # 已有 .dev.vars 时跳过，不能覆盖凭据
npm run dev:cloud
# 另开终端，签发隔离 profile；不要使用正式配置或正式域名
node scripts/cloud-admin.mjs enroll --url http://localhost:8790 --name '本机开发' --out .temp/dev-profile/config.json
$devProfile = Join-Path (Get-Location) '.temp/dev-profile'
dotnet run --project apps/desktop -- --profile $devProfile
```

默认 Wrangler 配置仅用于隔离开发；不要将开发客户端连接到维护者的正式服务。普通用户使用安装包，不需执行上述命令。独立静态官网位于 `site/`，开发方式见 [官网说明](site/README.md)。

## 许可证与安全

项目自有代码采用 [MIT License](LICENSE)，Copyright (c) 2026 MTuoeAry。第三方依赖、图标、运行时及 Windows SDK 组件分别遵循原许可证；MIT 不覆盖它们。见 [第三方说明](THIRD_PARTY_NOTICES.md)、[原始审计](doc/PUBLIC_RELEASE_AUDIT.md) 和 [本地修复记录](doc/PUBLIC_RELEASE_HARDENING.md)。

不要在 Issue、截图或提交中公开设备文件、配置备份、手机授权、Cookie、Token 或未脱敏日志。发现安全问题请先私下联系维护者；更多说明见 [SECURITY.md](SECURITY.md)。

## 接手项目

以下是开发和维护资料，部分记录描述旧 Node/Tunnel 架构及历史实测，并非当前安装要求。接手开发请先读 [doc/HANDOVER.md](doc/HANDOVER.md)，正式部署与恢复见 [CLOUD_MIGRATION.md](doc/CLOUD_MIGRATION.md)。

- [Agent 接手指南](AGENTS.md)说明接手顺序、开发边界和交接要求。
- [开发路线图](doc/ROADMAP.md)记录当前任务、里程碑、验证状态和交接记录。
- [测试记录](doc/TESTING.md)记录实际执行过的验证及结果。
- [产品需求](doc/跨网络电脑音乐遥控器——完整产品开发需求.md)、[工程规范](doc/项目开发与工程管理要求.md)和[项目补充要求](doc/项目补充要求.md)定义项目范围和开发约定。

## 开发者：早期播放器探针

在 Windows 上用 PowerShell 运行（网易云需处于登录并播放状态）：

```powershell
# 只读读取当前 SMTC 会话与曲目元数据
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\probe\smtc-probe.ps1

# 环境诊断（会话 ID、音频设备、SMTC 可用性）
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\probe\env-diag.ps1

# 注入全局媒体键
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\probe\media-key.ps1 -Key PlayPause
```
