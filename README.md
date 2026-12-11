# Orange Remote

用手机网页/PWA 扫码控制 Windows 上的音乐。供个人及少量朋友使用，以稳定、美观、易安装和低维护为目标；功能够用后进入日常维护。

当前稳定版 **0.4.3**。正式入口：<https://music.orangestar.asia/>。安装步骤见 [INSTALLATION.md](doc/INSTALLATION.md)，当前部署和恢复见 [CLOUD_MIGRATION.md](doc/CLOUD_MIGRATION.md)。

> **接手开发请先读 [doc/HANDOVER.md](doc/HANDOVER.md)**：技术栈、启动方式、架构要点、
> 已验证结论、待办清单与踩坑记录。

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
├── apps/desktop/          Windows 客户端（C#/.NET 8 WPF，SMTC + 媒体键）
├── apps/web/              移动端 PWA
├── installer/             当前用户 Windows 安装包脚本
└── tools/                 协议、恢复、安装与播放器探针
```

## 本地开发

```powershell
npm ci
npm run build:cloud
node scripts/cloud-admin.mjs init-local # 已有 .dev.vars 时跳过，不能覆盖凭据
npm run dev:cloud
# 另开终端，签发隔离 profile；不要使用正式配置或正式域名
node scripts/cloud-admin.mjs enroll --url http://localhost:8790 --name '本机开发' --out .temp/dev-profile/config.json
dotnet run --project apps/desktop -- --profile H:\Network-Music-Remote-Control-cloud\.temp\dev-profile
```

将示例 profile 改为实际工作区的绝对路径。默认 Wrangler 配置仅用于隔离开发；正式部署显式使用 `apps/cloud/wrangler.production.jsonc`。普通用户直接使用安装包，不需执行上述开发命令。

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
