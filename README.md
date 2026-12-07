# 跨网络电脑音乐遥控器

用手机扫码绑定电脑，在不同网络上控制 Windows 音乐播放并查看当前歌曲。项目计划交付 Windows 客户端、移动网页与 PWA、微信小程序和后端服务。

当前处于**第 0 阶段核心技术验证**。Git 与工程基线已初始化，首轮播放器实测已部分完成，技术栈待定。

## 当前进展

- 已验证网易云音乐 3.1.44 为 CEF 架构，**无本地 API、无 UI 自动化控件**，
  唯一可行控制通道为 Windows SMTC 与全局媒体键注入。
- **阻塞项**：网易云在已登录并播放时是否向 SMTC 注册会话并可读出曲目信息，尚未验证
  （需人工登录并播放后重跑探测脚本）。

详见[测试记录](doc/TESTING.md)与[开发路线图](doc/ROADMAP.md)。

## 目录结构

```
.
├── AGENTS.md              Agent 接手指南
├── README.md
├── doc/                   需求、规范、路线图与实测记录
└── tools/probe/           第 0 阶段最小验证脚本（SMTC 探测、媒体键注入、UI 自动化、截屏）
```

应用工程（Windows 客户端、后端、移动端）尚未初始化。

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
