# Orange Remote 0.5.0 正式发行（准备阶段，尚未上线）

> 状态：2027-01-01 发行准备与全量回归已完成；**未推送 Git、未部署云端或官网、未发布 GitHub Release**。
> 已创建未发布的 GitHub Release 草稿 `v0.5.0`（ID `506370681`），四个附件已上传并核对大小；本地标签 `v0.5.0` 指向最终发行提交。发布前必须使用 `tools/check-release-target.mjs` 严格只读校验远端标签实际提交、草稿 ID/状态、版本号与四个附件经 GitHub REST API 下载的 SHA-256。
> 当前线上稳定版仍为 [v0.4.5](RELEASE_0.4.5.md)（GitHub Latest），正式中转 `orange-remote-staging` 为 `bd8ff460-3ac5-48dd-a628-79d50120af5d`，官网 `orange-remote-site` 为 `0fd1cc09-7d04-463d-85ec-97bba2dcda8b`。
> **本机客户端状态（2027-01-01 所有者确认「直接卸载」）**：已结束正式目录 0.4.5 客户端进程（PID 14156），将 `Nmrc.Desktop.exe`、`Nmrc.Desktop.exe.previous-49755396c29f4caa9a5fa980410279e6` 与桌面快捷方式送入回收站；完整备份在忽略目录 `.temp/uninstall-backup-20270101/`（哈希与原件一致）。已清理卸载残留的 `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Run\NmrcRemoteControl` 失效启动项（原指向已删除 EXE）；RunOnce、启动文件夹无残留，计划任务仅剩旧架构已禁用的 `NMRC-Server` / `NMRC-Tunnel`。`%APPDATA%\Nmrc` 的设备身份与手机授权原样保留；隔离测试客户端（`.temp/p2-test/desktop-v2`）未触碰。如需恢复正式客户端，可从备份或 0.5.0 安装包重装并直接续用原授权。

## 本轮源码与构建

- 开发分支 `codex/mobile-remote-review`，基线 `f5240ff`（含封面镜像优化），本轮新增构建/夹具/官网文案调整尚未提交。
- 正式桌面构建默认启用 `-p:EnableLanDirect=true`，`scripts/package-desktop.mjs` 与 `scripts/package-installer.mjs` 均校验原生直连库与嵌入许可；`datachannel.dll`（`MediaToolkit.WebRtc.Native.win-x64` 0.24.6.1，MPL-2.0）随单文件内嵌分发，MPL-2.0 全文已收录并嵌入 EXE 的第三方声明。
- 桌面诊断页补充局域网直连与防火墙提示；不自动添加系统级防火墙规则、不关闭防火墙，被拦截时继续走云端。
- 官网 0.5.0 文案与下载元数据已本地更新并通过 `astro check`、6 页构建与首屏回归，**未部署**。

## 发行文件与校验

| 附件 | 字节 | SHA-256 |
| --- | ---: | --- |
| OrangeRemote-Setup-0.5.0.exe | 57546029 | `0889373d8e810548734a0b772a87d1da077d7b9a96cc0443a2716caa71142928` |
| Nmrc.Desktop.exe | 206368520 | `89d0f6af7ecab9f0249e81161dff5ab25556ae94f93e793f6a18693c04cd87f1` |
| installer-0.5.0.json | 172 | `b5ef32d170d543cbe8eef71796c036b3515295d573faeeb39b0f3f9642b7dbe8` |
| latest.json | 130 | `a1fca7ed915aaf5a61542918824208629bcaf78f9d1c5c617762f966af454f01` |

## 关键验证结果（本轮实际执行）

- 自动化：TypeScript 检查通过；协议 53、旧后端 59、云端 47 项全过；普通与云端构建通过；桌面普通/直连构建各 86 项通过。
- 直连与授权：真实 WebRTC 回环集成 10 项、慢读回（首条回执 65 ms、真实状态 1593 ms）、36 秒保活、顺序 5 场景、撤销 8 场景、撤销恢复 4 场景、指令生命周期 3 场景、压力回归、缺原生库兼容均通过；网络提示 4 项、诊断、手机会话、队列传输 32 项通过。
- 单文件发行程序实测：内嵌 `datachannel.dll` 加载成功（`LAN: enabled=True ... native=True`），与浏览器建立真实 WebRTC 私有直连并完成 ping/pong（`peer-open ... private=True`，32 ms）。
- 安装器：隔离安装 0.4.5 → 升级 0.5.0 → 卸载三步通过；更新替换与启动失败回滚由桌面检查覆盖。
- 官网：`astro check` 45 文件 0 诊断，6 页生产构建通过。`tools/check-site.mjs` 已更新适配当前两 section 首页（`#intro`、`#workflow`），串联 `check-site-hero.mjs` 完整重跑通过（5 页结构/构建一致/canonical/内链与 axe 0 违规 + 11 组 axe 0 违规 + 6 尺寸交互/步骤/内页/无脚本回归）。

详见 [测试记录](TESTING.md) 顶部与 `.temp/release-preflight-20270101/`（本机忽略目录，含草稿上传与验证日志）。

## 上线前待办与回退点

1. 提交本轮源码与文档，推送 `codex/mobile-remote-review` 与本地标签 `v0.5.0`（指向最终发行提交）。
2. 推送后运行只读校验 `node tools/check-release-target.mjs`：严格核对远端标签实际提交、草稿 ID `506370681`、草稿状态、版本号与四个附件经 GitHub REST API 下载的 SHA-256；不修改任何远端状态。
3. 部署 `apps/cloud/wrangler.production.jsonc`（保留原 Worker 名 `orange-remote-staging` 与 DO `personal`），先验证 0.4.5 旧客户端兼容，再发布草稿 Release 并设为 Latest。
4. 部署官网 `orange-remote-site`，核对下载链接与 HTTPS/WSS、PWA 缓存更新、既有授权与未授权拒绝。
5. 回退点：正式中转 `d709e5c6-9f80-4d54-bc90-51ff5e2b46d0`（v0.4.5 发布版）与 `bd8ff460-3ac5-48dd-a628-79d50120af5d`（当前手机授权恢复版）；官网 `88e5e589-89cd-43ab-955d-63f97eceff7d`；GitHub 保留 v0.4.5 发行与附件。

## 已知限制

- 防火墙：局域网直连需要程序入站 UDP 放行；无权限时云端遥控正常。本轮未新增系统级高权限配置。
- 网易云播放详情页期间进度不可读、点歌确认超时；收起回主界面恢复。
- 需联网使用，完全断网时不能独立遥控；Android 真机与其他播放器未逐一验证。
