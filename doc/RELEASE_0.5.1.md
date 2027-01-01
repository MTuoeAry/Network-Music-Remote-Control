# Orange Remote 0.5.1 正式发行

2027-01-02（北京时间）发布 [v0.5.1](https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/tag/v0.5.1)，发行提交 `13190ee419dce1076e0528af8d9593c090c384d3`，分支 `codex/mobile-remote-review`。GitHub Release ID 为 `506668872`。

## 这次更新

- Windows 在网易云刚启动、播放栏或列表尚未准备好时有限等待，只重试读取控件。队列校验、撤销保护与单次点播不变。
- [手机遥控器](https://music.orangestar.asia/) 回到前台时检查更新，资源就绪后显示刷新提示。先前一直打开的旧页面需手动刷新一次。不要清网站数据或解绑。
- [官网下载](https://orangestar.asia/download) 已同步。现有用户在「设置 → 软件更新」检查更新。保留原授权，安装包不会修改防火墙。若直连受阻可走云端。

## 发行包

| 附件 | 字节 | SHA-256 |
| --- | ---: | --- |
| OrangeRemote-Setup-0.5.1.exe | 57550281 | `22011985ebc9b15a1c8a5223e310f9f2354d429b9f4d3591fe6a0108a3ff91ac` |
| Nmrc.Desktop.exe | 206372616 | `fbbe8c9905433a7099663f9f6536da83e49ed49b2f9cc7265ab764229a46e732` |
| installer-0.5.1.json | 172 | `e387195340ff6985a08b93344a73d514c41612cced17a14702b506e06b8a416f` |
| latest.json | 130 | `3c87cf2c7695a0c0bc17825588cf54f36b2128dda3f61826ebd9d651260f0cb4` |

## 验收与回退

- 中转和手机网页沿用 `orange-remote-staging` 与 DO `personal`，维护入口保持关闭，部署 ID 为 `af41fc75-1c96-4d33-b495-219df94ea489`，前一版 `dfc8333b-380c-4e9f-89df-dab8ffbedbd9`。
- 官网 `orange-remote-site` 部署 ID 为 `a4fa0331-5d8f-4753-9075-d9f67ec5bd5a`，前一版 `20fe583c-1f09-4c97-a44e-a6424a99e698`。回退时先确认当前版本，仅回退受影响的 Worker，保留现有设备、授权和数据库。GitHub 保留两个版本全部附件，需要停止推送时可把 v0.5.0 恢复为 Latest。
- 发布前用 Node 22、.NET SDK 10.0.405、Inno Setup 7.1.1 打包。普通与直连构建各 87 项，协议 53 项、后端 59 项、云端 47 项，队列传输 32 项、手机队列 8 项、直连集成 10 项、直连顺序 5 个场景、指令撤销 8 个场景、手机页面更新 5 项、启动 5 项、重连 8 项、离线与导航超时 11 项通过。使用隔离配置实测发行 EXE 加载 datachannel.dll，并与无头浏览器建立真实 WebRTC 通道。
- 官网 Astro 检查 0 诊断，6 页构建通过。用 Vite 预览时将无后缀路径映射到对应目录的 index.html，对 5 页内链、6 种尺寸及交互、无脚本和无障碍做完整回归。
- 草稿阶段通过 `node --use-env-proxy tools/check-release-target.mjs 0.5.1 506668872` 核验远端标签和草稿，下载四个附件比对大小与 SHA-256。GitHub 附件下载通过现有本机代理，TLS 严格验证。该命令仅用于草稿，发布后改用公开下载和更新接口核对。
- 上线后验证手机网页入口及 JS、CSS、SW、manifest，官网 5 页及安装包地址、摘要，均与本地生产构建一致。未登录的更新与会话接口返回 401，管理入口返回 404，不带 Origin 的匿名 WebSocket 握手返回 403。现有 0.5.0 设备的只读更新检查返回 0.5.1 和正确大小、摘要。直接访问 github.com 首次超时，使用现有代理时单连接中断，改用匿名分段下载并核对 Content-Range，整包 SHA-256 一致。
- 未重装用户客户端或更改系统防火墙。未重启用户的网易云复现冷启动，未做 iPhone 真机跨版本验证和安装器实机覆盖。日志位于本地忽略目录 `.temp/release-051/`。
