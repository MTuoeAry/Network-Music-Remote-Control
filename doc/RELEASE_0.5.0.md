# Orange Remote 0.5.0 正式发行

2027-01-01 21:20（北京时间），[v0.5.0](https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/tag/v0.5.0) 已发布为 GitHub 最新稳定版，标签 `v0.5.0` 指向发行提交 `e3fd3597cd901f0989b168b815d6a490946891dd`（分支 `codex/mobile-remote-review`，基于 `f5240ff` 的封面优化）。原有 0.4.4/0.4.5 发行与附件均保留。

- 正式中转 `orange-remote-staging`：`dfc8333b-380c-4e9f-89df-dab8ffbedbd9`（上一版 `bd8ff460-3ac5-48dd-a628-79d50120af5d`），沿用原 SQLite Durable Object `personal`，管理入口关闭，设备身份与手机授权保留。
- 官网 `orange-remote-site`：`20fe583c-1f09-4c97-a44e-a6424a99e698`（上一版 `0fd1cc09-7d04-463d-85ec-97bba2dcda8b`）。
- 手机遥控器：<https://music.orangestar.asia/>；官网：<https://orangestar.asia/>。

## 下载与校验

Windows 下载地址：<https://orangestar.asia/download>（指向 v0.5.0 安装包）。旧版可在桌面端「设置 → 检查更新」升级，无需重新扫码；新电脑首次联网自动登记。

| 附件 | 字节 | SHA-256 |
| --- | ---: | --- |
| OrangeRemote-Setup-0.5.0.exe | 57546029 | `0889373d8e810548734a0b772a87d1da077d7b9a96cc0443a2716caa71142928` |
| Nmrc.Desktop.exe | 206368520 | `89d0f6af7ecab9f0249e81161dff5ab25556ae94f93e793f6a18693c04cd87f1` |
| installer-0.5.0.json | 172 | `b5ef32d170d543cbe8eef71796c036b3515295d573faeeb39b0f3f9642b7dbe8` |
| latest.json | 130 | `a1fca7ed915aaf5a61542918824208629bcaf78f9d1c5c617762f966af454f01` |

严格校验命令（TLS 严格验证，只读）：

```powershell
$env:HTTPS_PROXY='http://127.0.0.1:7890'
$env:NO_PROXY='api.github.com,github.com,localhost,127.0.0.1'
node --use-env-proxy tools/check-release-target.mjs
```

已核对远端标签实际提交、草稿 ID `506370681`、草稿状态/版本、四附件经 GitHub REST API 下载的字节数与 SHA-256，并匿名下载公开安装包核对摘要一致。

## 发行内容与工程收口

- 手机端：新版界面、网易云播放队列浏览与点歌/单次插播、进度显示与拖动、四种播放模式、网易云独立音量与系统音量切换、定时暂停与自定义时长、锁屏/后台恢复与换网优化、授权恢复与重新扫码体验、高清封面与加载动效。
- 局域网直连：同网自动尝试直连、不可用时自动走云端、恢复后重新协商；保留指令去重、真实状态确认与授权撤销。正式桌面构建默认启用 `-p:EnableLanDirect=true`；单文件发行 EXE 实测内嵌 `datachannel.dll` 加载并建立真实 WebRTC 私有直连（32 ms）。
- 原生库许可：`MediaToolkit.WebRtc.Native.win-x64` 0.24.6.1（MPL-2.0），MPL-2.0 全文已收录并嵌入 EXE 第三方声明，`scripts/package-desktop.mjs` 与 `scripts/package-installer.mjs` 均校验原生库与声明。
- 桌面诊断页补充局域网直连与防火墙提示；不自动添加系统级防火墙规则、不关闭防火墙，被拦截时继续走云端。

## 上线验收结果

- 官网五页与 404 返回正确（200/404），页面内容与本地构建一致；下载页链接与 SHA-256 为 0.5.0；匿名下载安装包字节与摘要一致。
- 手机遥控页与 `sw.js` 与本地构建一致（缓存资源指向 `index-uNXYMGKA.js`）；`/api/health` 200；`/api/session`、`/api/desktop/update` 匿名 401；管理入口 404；WSS 未授权握手被拒绝（403）。
- 独立验收设备登记 201 后，`/api/desktop/update` 返回 `0.5.0` 及正确 SHA-256/大小，确认旧客户端可发现新版更新；该验收身份占用一个登记名额，未持有凭证、不影响既有设备与授权。
- 发布前完整回归：TypeScript 检查、协议 53/旧后端 59/云端 47、桌面普通/直连各 86、直连集成 10 + 慢读回（65/1593 ms）+ 36 秒保活、撤销/生命周期/压力/缺库兼容、隔离安装器安装/升级/卸载、官网完整检查（5 页与 11 组 axe 0 违规 + 6 尺寸交互/内页/无脚本回归）均通过。详见 [测试记录](TESTING.md)。

## 本机客户端状态

2027-01-01 所有者确认「直接卸载」：已结束正式目录 0.4.5 客户端进程，将 `Nmrc.Desktop.exe`、`Nmrc.Desktop.exe.previous-49755396c29f4caa9a5fa980410279e6` 与桌面快捷方式送入回收站，完整备份在忽略目录 `.temp/uninstall-backup-20270101/`；已清理卸载残留的 `HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Run\NmrcRemoteControl` 失效启动项。`%APPDATA%\Nmrc` 的设备身份与手机授权原样保留，隔离测试客户端未触碰。如需恢复正式客户端，可从备份或 0.5.0 安装包重装并直接续用原授权。

## 回退方案

- 云端：先核对线上版本，再用 `apps/cloud/wrangler.production.jsonc` 回退到 `bd8ff460-3ac5-48dd-a628-79d50120af5d`（手机授权恢复版）或 `d709e5c6-9f80-4d54-bc90-51ff5e2b46d0`（v0.4.5 发布版）；不要重建 Worker 或 DO `personal`。
- 官网：用 `site/wrangler.production.jsonc` 回退到 `0fd1cc09-7d04-463d-85ec-97bba2dcda8b`，并确认下载链接同步回 v0.4.5。
- GitHub：保留 v0.4.5 及更早发行；如需撤回 Latest，可在 GitHub 后台将 Latest 改回 v0.4.5（不删除 v0.5.0 发行与附件）。
- 客户端：已安装 0.5.0 的电脑可用备份或 v0.4.5 安装包回退，配置与授权沿用；0.4.5 客户端与新版云端兼容。

## 已知限制

- 防火墙：局域网直连需要程序入站 UDP 放行；无权限时云端遥控正常。本轮未新增系统级高权限配置。
- 网易云播放详情页期间进度不可读、点歌确认超时；收起回主界面恢复。
- 需联网使用，完全断网时不能独立遥控；Android 真机与其他播放器未逐一验证，朋友电脑首次安装与 iPhone 相机扫码按自然使用反馈补验。
