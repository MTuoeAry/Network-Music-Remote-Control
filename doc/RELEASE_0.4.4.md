# 0.4.4 正式发行与公开历史更新

**2026-12-14 19:56（北京时间）已发布稳定版并设为 Latest**。所有者明确授权使用清理后的仓库更新 GitHub 历史、发行 0.4.4 和更新官网下载信息。

- [正式发行](https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/tag/v0.4.4)
- [Windows 安装包](https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/download/v0.4.4/OrangeRemote-Setup-0.4.4.exe)
- 版本标签 `v0.4.4` 指向 `8dab07e211c6c5f5476805ae02f8336d6435871a`；桌面与打包源码和此前已验证候选一致，没有重新覆盖构建。

## 历史与源码

从清理镜像建立 `H:\OrangeRemote-release-0.4.4` 工作树，只更新远端已有的 `main`、`codex/cloud-relay`、`v0.4.1`、`v0.4.3`，并增加 `v0.4.4`。推送前核对完整预期旧 SHA，使用显式 lease 和 atomic push，未将其余本地分支、Codex 内部引用或离线恢复备份发布。

主分支推进到本次完整版本，根许可证在 GitHub 识别为 MIT。旧发行附件仍保留，旧标签已经指向对应的清理历史；旧发行的 target 元数据已同步为清理后的提交/主分支，没有修改旧附件字节。

**GitHub 全新克隆验收**：两个分支、三个标签符合预期；原私人截图对象不存在；扫描 1,147 个文件/提交对象，指定私人标识和凭据匹配为 0。Gitleaks 只有已核对的偏好键误报。原提交映射和私密恢复资料留在本机忽略目录，不进入远端。

**仍需平台处理的边界**：按旧 SHA 的缓存截图访问测试仍返回 200。替换分支/标签不会自动清除 GitHub 的缓存、不可达对象或第三方已下载的副本，不能声称所有旧副本已消失。精确清理申请已写入本机忽略目录 `.temp/publish-0.4.4-20261214/github-cache-cleanup-request.md`；旧敏感链接没有放入本公开记录。向 GitHub Support 提交私密工单另行等待所有者授权。

## 发行附件

四个上传附件的 GitHub digest 与本地版本化文件的大小和 SHA-256 全部一致，先验证 Draft 再发布稳定版：

| 附件 | 字节数 | SHA-256 |
| --- | ---: | --- |
| OrangeRemote-Setup-0.4.4.exe | 55,431,631 | `0376ee2cddd4b71d3fbecd805ad9c5072e12588cc01e155e05d9cf405ccdef06` |
| Nmrc.Desktop.exe | 198,999,048 | `879b28026f741be513e86901aebf752a7e9eec98a1230ca442e66566e218e8bd` |
| installer-0.4.4.json | 172 | `99391c348a322f29819f3cdecc26b4f97ba48fdb1a6998ffe1438a1a894b9f79` |
| latest.json | 130 | `3afdc6a4321ac44b535067c6a511fec61594eeb9650ae2e0195831f895090201` |

另外从正式公开链接**匿名完整下载**安装包，摘要再次一致。Release 不是 Draft/Prerelease，匿名 GitHub Latest 返回 0.4.4。

## 授权与自动更新验收

实际使用原有设备凭据及 **0.4.3 的 .NET 8 更新器**，走正式 Worker → GitHub Release 完整下载 198,999,048 字节 EXE，版本、大小、摘要通过；真实包在隔离副本中替换成功，模拟启动失败时恢复精确旧字节。没有启动正式更新辅助进程、替换当前安装或触碰正式 IPC。

- 原 `%APPDATA%\Nmrc\config.json` 前后字节完全一致；临时凭据副本已清除。
- 匿名 `/api/session` 与 `/api/desktop/update` 仍为 401，维护 `/api/admin/export` 为 404。
- 手机 PWA 入口发布前后字节一致；没有部署 Worker/PWA、修改 DNS、创建新 DO、变更设备授权、配对或自动更新机制。
- 电脑上原 0.4.3 可继续使用，用户通过“设置 → 检查更新”升级，无需重新导入授权或绑定手机。

## 官网

下载数据、安装指南、更新日志、隐私页版本和 README 同步到 0.4.4，SHA-256 仍默认折叠。35 文件 check 0 错误/警告、五页构建、13 个可访问性/交互场景通过，五种视口无横向溢出。下载按钮链接经过匿名完整下载验证。

独立官网尚未配置正式域名/托管；本轮更新的是官网源码和本地构建，预览仍在 `http://127.0.0.1:4321/`，**未把官网覆盖到 `music.orangestar.asia`**。首次上线官网仍需确定其独立域名与托管位置。

## 后续开发入口

继续使用清理后的 `H:\OrangeRemote-release-0.4.4`（Git 公共目录 `H:\OrangeRemote-public-clean.git`）。原 `H:\Network-Music-Remote-Control` 及旧云端工作树仍含未清理恢复历史，只用于本地备份/证据，**不要将旧分支合并或推回 GitHub**。原始运行配置不在源码内，保持原位置不动。

实际原始发布证据保存在旧工作区的忽略目录 `.temp/publish-0.4.4-20261214/`；公开核验摘要见 [发行验收](evidence/release-0.4.4-20261214/verification.json)。安装包仍未签名，另一台朋友电脑的完整安装与 iPhone 行为继续按实际反馈验证。
