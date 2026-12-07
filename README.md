# 跨网络电脑音乐遥控器

用手机扫码绑定电脑，在不同网络上控制 Windows 音乐播放并查看当前歌曲。项目计划交付 Windows 客户端、移动网页与 PWA、微信小程序和后端服务。

当前处于**第 0 阶段核心技术验证**。Git 仓库已建立并推送至私有远程仓库，网易云音乐兼容性实测已取得关键突破，技术栈待定。

## 当前进展

- **原阻塞项已解除**：网易云音乐 3.1.43 在播放状态下会注册 SMTC 会话，
  歌名、歌手、封面、播放状态均可读，播放 / 暂停 / 切歌能力可用。
- **已验证暂不支持**：播放进度、播放模式（随机 / 循环）、专辑信息。
  首版界面需按能力检测降级，不展示进度条。
- **新发现已排除**：网易云监听本地端口 `127.0.0.1:20017`，经探测判定为内部 IPC，
  不提供可用接口，不作为控制通道。控制通道确定为 **SMTC + 全局媒体键注入**。
- **已验证**：SMTC 状态实时变化（同一会话内歌名随切歌变化），满足状态同步前提。
- **已验证**：全局媒体键注入对网易云全部核心控制生效——播放暂停、上一首、下一首、
  音量增减、静音均实测确认。音量作用对象为 Windows 系统主音量（非播放器独立音量）。
- **第 0 阶段结论**：首版核心闭环（控制 + 状态读取）的技术通道已完全验证可行。
- **待验证**：封面缩略图传输体积、跨网络控制链路。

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
