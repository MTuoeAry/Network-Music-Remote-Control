# 云端迁移开发与交接

> **2026-12-14 更新发行状态**：GitHub 稳定 Latest 已为 **0.4.4**，正式 Worker 无需重新部署即可按原更新接口提供新版本。已用原 0.4.3 更新器/现有设备凭据完整下载并验证新包，原配置不变，维护入口仍关闭。所有者电脑当前安装未被本次发行替换；手机 PWA 与云端身份库未变。见 [0.4.4 发行记录](RELEASE_0.4.4.md)。下文 0.4.3 的迁移收尾记录保留为历史，不代表当前 GitHub Latest。

## 当前正式状态（2026-12-11，0.4.3）

- **手机 UI 后续发布**：所有者授权后，将 `codex/pwa-ui` 的 `e3a007c` 发布至相同正式 Worker；当前版本 **`ca6353b8-084d-463e-9886-2b67f9dc3d50`**，新缓存 `nmrc-cloud-c5197c150e4ea2f1`。下方 `cd26d036-8365-4237-b1f7-60835d2f0cad` 是上一部署版本，已保存供回退参考。此次仅 PWA 呈现资源变化，后端/生产配置/DO 名称未改，桌面仍 0.4.3。正式资源逐字节校验通过，所有者真机验证待反馈。见 TESTING 1.41。

- **迁移已收尾**：正式入口 `music.orangestar.asia` 由 Worker Route 承接，Windows 主动出站 WSS，保留原身份和手机授权；本地 Node/Tunnel 的两个任务保持 Disabled。本轮不改 DNS。
- 正式桌面 **0.4.3.0**，已迁至 `%LOCALAPPDATA%\Programs\Orange Remote`；自启指向该目录。已走通 0.3.2 内置升级到 0.4.1、0.4.3 安装及真实卸载重装，配置字节、身份和播放器偏好保留。
- 所有者明确确认**正式版** iPhone 主屏幕图标打开即用；此前“需要绑定”反馈一度涉及正式/测试图标混淆，不能据此认定正式凭据丢失。另对源码发现的恢复边界补强，6 项隔离浏览器测试通过。
- GitHub **v0.4.3 为稳定 Latest**，4 个文件完整上传。更新 EXE `192608484` 字节，SHA-256 `7f1af32fb87cc2d11073c9a0ecc5fa9193947b3fd63d57a5b3378b42da0fd7b0`；安装包 `54020059` 字节，SHA-256 `a1fcb669b99bf3d7324a18b3f2f43ee7b9859b0e2a0e49ad8f91922666081197`；GitHub 资产摘要均与本地相符。
- 构建源 `64477f1f667e92fcc72ec8dd8794529096d5064e`，正式 Worker 版本 `cd26d036-8365-4237-b1f7-60835d2f0cad`。生产配置是 `apps/cloud/wrangler.production.jsonc`，不再固定候选 Release ID/标签。
- **维护已关闭**，携带原维护凭据请求返回 404；旧凭据交换仅保留至 **2026-12-18 16:34:51（北京时间）**，按服务端时间自动拒绝，漏配截止也拒绝；已有 Cookie 不受关闭影响。
- 保留既有 Worker 内部名称 `orange-remote-staging` 和单个 SQLite DO `personal`，避免意外建立空身份库。旧 `orange-remote-staging.orangestar.asia` 目前是同一 Worker 的历史别名，**不是隔离测试环境**。默认开发配置已改为 `orange-remote-dev` 且无正式域名路由，本轮未另部署开发 Worker。
- `GITHUB_RELEASE_TOKEN` 和 `MAINTENANCE_TOKEN` 保持云端 Secret；不下发给客户端。普通用户只需通用安装包及维护者一次性签发的独立设备文件，见[安装说明](INSTALLATION.md)。

当前核对证据在忽略目录 `.temp/release-finalization-20261211`：安装/卸载日志、前后配置与 0.4.1 恢复文件、正式更新源与维护关闭核对。含私密资料，不得提交。验收专用电脑身份已撤销，随后凭据请求被拒绝，测试进程已退出。

最终已通过真实 GitHub Latest → Worker → 原生更新器完整下载 0.4.3、大小/哈希/版本校验与隔离副本替换/故障恢复，共 3 项；没有拿元数据成功代替下载成功。具体覆盖和自动化边界见 [TESTING.md 1.39](TESTING.md#139-正式云端更新与安装收尾2026-12-11)。

已有回滚演练和本轮授权恢复/安装检查继续有效；未启动长期稳定性、全国网络或固定次数延迟专项。后续按[短期路线](SHORT_TERM_PLAN.md)进入基础功能/异常处理收口，增强暂不开展。

## 部署、恢复与操作边界

正式部署先构建云端，再使用生产配置：

```powershell
npm run build:cloud
npx wrangler deploy --config apps/cloud/wrangler.production.jsonc
```

不要用默认开发配置部署正式环境。日常更新从 GitHub Latest 获取，下载时按版本读取对应标签，旧版下载不会随 Latest 漂移。设备签发/撤销及安装步骤集中在 [INSTALLATION.md](INSTALLATION.md)，维护结束必须关闭入口。

恢复优先用已保留的 **0.4.1 云端兼容客户端**，保留当前配置与授权；不能单独把 0.3.2 放回新云端。只有需要整体回滚旧 Node/Tunnel 架构时，才使用 `.temp/production-cutover-20261211-083013`：先导出云端最新授权/撤销记录，再用 `merge-local` 合并到旧库副本，核对后切回；不能直接覆盖旧库或恢复已撤销授权。

以下是迁移阶段历史，**不代表当前状态，也不是日常启动步骤**。

## 历史迁移过程

> **正式切换进行中，2026-12-11**：所有者已授权直接切换。`music.orangestar.asia/*` 已由现有 Worker 原生路由接管，health `cloudVersion=1`；原电脑及 71 条授权已导入（1 条有效），旧 Node/Tunnel 任务均 Disabled。正式配置已改为 `wss://music.orangestar.asia/ws`，但桌面文件仍是 **0.3.2.0**，安装尚未完成。直接启动安装器的命令被自动审批拒绝（仅给出 blocked by policy），改走应用内更新时电脑操作被用户中断。当前客户端 PID 16156；继续时优先通过设置内更新到已提供的 0.4.1，验证版本握手和云端连接，再关闭维护入口、整理正式配置与发布记录。**不能把本次中断视为迁移完成。**
> 回滚快照：忽略目录 `.temp/production-cutover-20261211-083013`，含原 exe/配置/任务 XML/一致性数据库及前后云端授权。迁移交换截止 `2026-12-18 08:34:51 UTC`，维护入口暂已开启用于切换；完成后必须关闭。Custom Domain 因原记录由外部管理被拒绝，改用 Worker Route；现有 Tunnel DNS 留作回滚，已停的隧道进程不参与服务。

当前为 **0.4.1 候选 / 独立测试环境**。生产仍是 0.3.2 + 本机 Node + Tunnel。
工作目录 `H:\Network-Music-Remote-Control-cloud`，分支 `codex/cloud-relay`，基线 `bdbf4fd`。
候选包构建源提交 `1b79587`，版本 `0.4.1`，192604388 字节，SHA-256 `9aaa867f9ef9725467b02ae20c33094afe6e212257203d735d8639e1da767a6b`。
尚未迁移真实授权、替换正式客户端或变更 `music.orangestar.asia`。
2026-12-11 所有者已反馈 iPhone 蜂窝网访问、扫码与桌面确认、音乐控制、添加测试主屏幕图标并关闭重开均无问题；此项记为真机人工验收通过。

## 已实现

- `apps/cloud`：Worker + 单个 SQLite RelayHub DO，Hibernation WebSocket、自动心跳响应。
- 复用协议 v1 业务消息及校验、Node 凭证哈希格式；额外以 `cloudVersion:1` 协商云端传输。
- 桌面主动 WSS，25 秒心跳、75 秒存活期限；连接/握手/发送有界，退避加抖动。
- 桌面会话 epoch 隔离、5 秒指令期限、SQLite 回执去重；离线不排队、不重放。
- 配对公开会话 5 分钟一次性有效、首次桌面核对确认、失败尝试及待确认数量限制。
- 手机长期凭证仅存 HttpOnly/Secure/SameSite Cookie；脚本存储只有 `@cookie` 标识。
- 原手机令牌可通过正文交换 Cookie，默认关闭迁移入口；不把凭证放 URL/manifest。
- 封面兼容原桌面 32 位十六进制 ID，鉴权读取、缓存淘汰后的按需重传。
- GitHub Release 更新代理保留原版本/大小/SHA-256 下载接口，服务端处理重定向并流式返回。
- 本地回滚桥支持云端 Cookie 和缓存的云端网页；回滚合并保留手机与电脑撤销状态。

## 测试环境

- 可用：`https://orange-remote-staging.orangestar.asia`，Worker `orange-remote-staging`。
- `workers.dev` 已部署，但本机直连超时；不可据此声称国内可用。
- 新测试子域名在确认 NXDOMAIN 后通过 Custom Domain 绑定。正式域名没有加入 Wrangler 配置。
- Cloudflare OAuth 由所有者完成；未启用收费产品或修改套餐。套餐账单读取未获权限，不能声称已完成账户账单审计。
- `.dev.vars`、`.temp/cloud-staging-secrets.json`、测试配置和浏览器 Cookie 均被 Git 忽略，禁止提交或展示。
- 测试环境维护入口已关闭，使用原维护密钥请求仍返回 404；旧令牌交换也关闭。Worker 入口检查当前开关，避免活动 DO 延后应用旧环境变量造成关闭延迟。
- 当前云端代码 `5e2a7cc`，部署版本 `a47a1ae1-b8cf-4f87-951c-4958e2ba3800`；维护关闭后更新元数据仍为 200。

## 本地开发

```powershell
npm ci
npm run build:cloud
node scripts/cloud-admin.mjs init-local
npm run dev:cloud
# 另开终端，为独立本地环境生成身份；不修改 %APPDATA%\Nmrc
node scripts/cloud-admin.mjs enroll --url http://localhost:8790 --out .temp/cloud-profile/config.json
dotnet run --project apps/desktop -- --profile H:\Network-Music-Remote-Control-cloud\.temp\cloud-profile
```

显式 `--profile` 隔离配置、Mutex、定时文件及更新目录，不开放正式本地控制管道，并禁用自启/安装更新。
常规启动仍加载原配置。不要用测试程序的 `--exit` 操作正式实例。

## 回归命令

```powershell
npm run build
npm run typecheck
npm test
dotnet run --project tests/desktop
node tools/check-cloud-transport.mjs
node tools/check-cloud-migration.mjs
# 可选：真实运行库只读备份 → 本地 workerd → 副本回滚；真实授权不会上传云端
node tools/rehearse-cloud-migration.mjs <只读源库路径> <原桌面配置路径>
# 实际 Windows 测试客户端在线，首次执行在桌面确认测试浏览器
node tools/check-cloud-web.mjs https://orange-remote-staging.orangestar.asia <公开配对会话码>
# 停止独立测试客户端后检查网页仍可访问和授权保留
node tools/check-cloud-web.mjs https://orange-remote-staging.orangestar.asia --offline
```

测试使用的 fixture 仅存在于自动化测试，不能当成真实播放器能力或性能证据。
实际浏览器检查只取消独立配置内的空定时器，不改变音乐播放或系统音量。

## 部署与更新

`npx wrangler deploy --config apps/cloud/wrangler.jsonc` 只部署测试服务；`--dry-run` 仅打包。
GitHub 工作流均手动触发；桌面工作流只创建 Draft Release，不会发布为最新版。
更新代理需 `RELEASE_REPOSITORY=owner/repo` 和私有仓库只读 `GITHUB_RELEASE_TOKEN` Secret。
测试固定 `RELEASE_TAG=v0.4.1` / `RELEASE_ID=477829529`；代理按 ID 读取并核对标签，客户端不会拿到 GitHub Token。正式环境不配置此测试固定项，仍读取 latest。
`codex/cloud-relay` 已获所有者许可并推送至私有仓库，未合并主分支。`v0.4.1` 已标记为 **Pre-release / 非 Latest**；GitHub latest API 仍为 404（仓库尚无稳定版）。由于真实 Contents-read 凭证可读仓库但读取草稿返回 403，测试交付改用预发布，没有扩大凭证权限。正式桌面/域名/更新源均未切换。
所有者已将 `GITHUB_RELEASE_TOKEN` 配置到测试 Worker。CLI 登录使用本机已有代理，上传凭证只留在本机，未用于 Worker。
已执行 `dotnet run --project tests/desktop -c Release --no-build -- --cloud-update .temp/cloud-stage-profile <只读的正式 0.3.2 exe>`：真实 GitHub → Worker → 原生更新器下载 192604388 字节，版本/大小/SHA-256 全部一致；下载包在 `.temp` 副本上替换成功，模拟启动失败后精确恢复原文件。
该入口不运行正式安装辅助进程、客户端或生产 IPC；本轮未做正式安装全流程。验证产生的包与替换副本已由入口清理，仅保留忽略目录中的验证元数据。

## 授权迁移与回滚

`scripts/cloud-admin.mjs` 支持 `export-local / import / export / merge-local`，凭证只从环境或忽略文件读取。
`export-local` 必须明确选择 `--config FILE`（核对桌面身份与数据库凭证）、`--device ID` 或 `--all true`；不默认迁移历史设备。导出只含所选电脑及其授权，保留已撤销记录。
`NMRC_CLOUD_ADMIN_TOKEN` 用于测试维护；云端默认关闭维护和旧令牌交换，仅维护窗口启用。
真实导出必须使用一致性读取，导入前停止相关连接，最终切换需冻结配对/撤销/指令后再取最终快照。
回滚先导出云端最新授权和撤销记录，再 `merge-local` 合并到停止服务的旧库副本；工具先做一致性备份。
默认只允许写 `.temp` 演练副本；正式地址或数据库需要显式 `NMRC_ALLOW_PRODUCTION=CONFIRMED`，这不是所有者批准的替代品。
合并不会覆盖不同身份，也不会从旧快照恢复已撤销授权。旧库无电脑撤销字段，因此回滚时禁用其凭证并撤销其手机授权。
回滚使用本分支中带 Cookie 桥的 Node 服务，不能把旧数据库直接覆盖回去；保留原 0.3.2 程序、库和 Tunnel 作为恢复材料。
真实数据副本演练已通过：原库 6 台历史电脑，仅选当前 1 台及其 71 条授权记录（1 条有效）；经过本地 workerd 导入/导出，原电脑凭证可认证、手机凭证摘要不变。副本撤销后合并旧快照不能恢复授权，未选电脑及全部历史记录保留，正式库授权核对不变。真实授权仅进入本地演练运行时，未导入 Cloudflare。
演练快照含授权摘要，只保存在忽略目录 `.temp/migration-rehearsal`，不得提交或分享。Windows workerd 最高支持 2026-08-06，因此本地测试沿用 2026-07-01，线上仍是 2026-12-01；真实线上手机与下载验收另有记录。

## 正式切换前仍需完成

1. 云端持续观察与真实账户用量确认；本轮功能及真机验证不等于 72 小时稳定性验收。
2. 获准正式切换后，在维护窗口执行最终授权快照/迁移、安装器全流程与版本握手验证；现阶段只完成副本演练，不提前改生产。
3. 所有者批准正式切换后，才调整 `music.orangestar.asia` 和正式桌面连接；不运行双活控制。
