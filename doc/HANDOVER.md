# 项目交接文档

> **2027-01-01 手机页面跨版本更新提醒，本地待发布。** 在此修复之前已打开的旧页面需要先刷新一次。已绑定手机可用原浏览器访问 https://music.orangestar.asia/?diag=0 关闭诊断并重新加载，无需清站点数据。后续版本由已运行本修复的页面检测资源变化。复验先构建云端网页，再运行 `node tools/check-shell-update.mjs`。本次未替换桌面程序，未改 v0.5.0 标签。

> **2027-01-01 v0.5.0 已正式发布。** 当前稳定版 0.5.0，标签 `v0.5.0` 指向 `e3fd359`；正式中转 `orange-remote-staging` = `dfc8333b-380c-4e9f-89df-dab8ffbedbd9`，官网 `orange-remote-site` = `20fe583c-1f09-4c97-a44e-a6424a99e698`。四附件经 GitHub REST API 严格校验一致，上线验收通过。详见[发行记录](RELEASE_0.5.0.md)。本机正式客户端按所有者确认已卸载，配置与授权保留，备份在忽略目录 `.temp/uninstall-backup-20270101/`。

> **2027-01-01 v0.5.0 发行准备完成，未推送、未部署、未发布。** 当前正式版仍为 0.4.5；正式中转 `orange-remote-staging` 为 `bd8ff460-3ac5-48dd-a628-79d50120af5d`，官网 `orange-remote-site` 为 `0fd1cc09-7d04-463d-85ec-97bba2dcda8b`。发行准备在 `H:\OrangeRemote-0.4.5` 的 `codex/mobile-remote-review`（基线 `f5240ff`）进行：正式构建默认启用局域网直连并内嵌 MPL-2.0 的 `datachannel.dll`，单文件发行 EXE 已实测真实 WebRTC 数据通道；新增防火墙权限提示但不自动提升权限；GitHub `v0.5.0` 草稿已准备（未发布）。详见[发行准备记录](RELEASE_0.5.0.md)、[路线图](ROADMAP.md)与[测试记录](TESTING.md)。

> **2027-01-01 P2 真机验证准备完成，本地未推送、未上线。** 手机端新增默认关闭的排查面板（`?diag=1` 开启并记住、`?diag=0` 关闭），只在通道打开且近期有 pong 时显示直连，按指令+路径记录回执与真实状态确认耗时、结果和分组中位/P95，可复制 JSON（无令牌/SDP/地址/歌曲）；`LanLink.health()` 与发包共用判定。操作步骤、隔离测试 Worker 与 `--profile` 直连测试版、S0–S10 场景与通过标准见 [P2 真机验证清单](P2_REAL_DEVICE_CHECKLIST.md)。新增 `tools/check-diag.mjs`（记录器单测、面板交互、健康判定、真实客户端云端路径/回执/状态确认/失败/超时/覆盖）；直连集成新增直连/云端路径、健康状态与超时记录断言。验证：类型检查、`build:cloud` 与 web 构建通过；协议 53、云端 47、桌面双构建各 82、直连集成 10 项（保活 11 项）、慢速 5 次回执 36–58ms/状态 1549–1594ms、压力与既有回归通过；`check-binding-recovery` 因本机 Edge 无头启动失败未通过（固定用 Edge 与旧本地服务器，与改动无关）。未部署、未推送、未启动真实客户端或操作真实播放器/桌面；剩余为按清单执行 iPhone/Safari 真机验证。

> **2027-01-01 第二轮 Codex 审查边界问题修复完成，本地未推送、未上线。** 提交 `c97a1b3`。撤销授权区分“待确认/已确认/正常”：本地撤销立即停止控制，发送失败保留意图并持久化到 `%APPDATA%\Nmrc\pending-revocations.json`；重连后自动查询授权列表并最多 4 次幂等补发，云端列表确认后才完成，确认墓碑 30 秒/128 条上限清理，不影响其他绑定；界面使用“等待联网后完成撤销”等普通文案。排队指令在 LAN 撤销、直连关闭、云端会话替换、超时、异常与释放时清理并写入终态、保留去重，不重放、不发迟到回执，已完成指令保持真实收尾；Native peer 计数纳入探针。验证：Codex 第二轮 `check-pending`/`check-close` 均 `pending:0` 且仅执行一次，`retry` 为 `automatic:1` 并只执行有效绑定 B；新增正式回归 `check-revocation-recovery` 4 项、`check-command-lifecycle` 3 项、`check-lan-stress`（100 次 WebRTC 建断、20 次路径切换、慢回读连续指令、3 绑定并发、5 轮重连撤销，资源归零/无持续增长）、协议 53、云端 47、队列 32、桌面双构建各 82、既有直连集成 10 项/慢速 5 次（回执 41–59ms、状态 1559–1586ms）/36 秒保活及既有回归通过。仍未部署、推送、替换客户端或操作真实播放器/桌面；真实 iPhone/Safari 等仍待验证。

> **2027-01-01 Codex 独立审查修复完成，未推送、未上线。** 提交 `d85310d`。默认与直连构建均记录撤销绑定并拒绝执行撤销后尚未开始的普通/队列点歌指令；手机主动解绑和删除会话由云端通知桌面 `binding.revoked`，旧中转缺字段时保持兼容但不具备该通知能力。直连就绪与首条状态两种到达顺序均可建立直连；`lan.available` 可携带桌面 epoch，首次 epoch 初始化不再清理已申请通道，旧连接/旧 epoch 隔离、换机重绑和撤销机制保留。验证：Codex 脚本两种构建 `revokedCommandRan=false`、两种顺序 `isLAN=true`/`cloudCommands=[]`/`next` 一次；正式回归 `tools/check-command-revocation.mjs` 两构建各 4 项、`tools/check-lan-ordering.mjs` 5 项（含手机先上线、电脑后启动/重启）；协议 53、云端 46、队列 32、桌面两构建各 81、直连集成 10 项与慢速 5 次（回执 34–82ms、状态 1550–1605ms）、36 秒保活及既有授权/重连/缺库检查通过。仍未部署或操作真实播放器/桌面；P2 真机跨设备验证待用户方便时配合，详见[直连交接](LAN_DIRECT_HANDOFF.md)与[测试记录](TESTING.md)。

> **2027-01-01 局域网直连回执、网络切换与授权边界已收口，本地未推送、未上线。** 在 `codex/mobile-remote-review`：`f9d2827` 与 `018278b`（`c6e1953` 保存原自动登记文档）。慢速读回连续 5 次首条回执 50–54ms、首条真实状态 1560–1568ms；减轻回执被播放器复查阻塞后，直连收发循环独占原生句柄，普通指令按序执行，云端与直连共用串行入口，回执绑定原始 peer/epoch/commandId。手机端按连接 epoch/设备隔离状态，支持 A epoch9 换绑 B epoch1、拒绝旧 socket/直连/低序号回退；隐藏关闭直连、回前台重协商，失败按退避重连并限制权限拒绝后的重复尝试，路径失效时下一指令走云端。桌面 35 秒云端新鲜度纳入直连授权，心跳提前确认会话；撤销立即拒绝新协商并取消排队指令，缺原生库时不宣告直连。回归：协议 53、云端 44、队列 32、桌面普通/直连各 81、直连集成 10 项及慢速 5 次、手机会话/权限 6 项、缺库兼容检查通过；跨 36 秒心跳边界保活通过。云端方案保留、直连仍默认关闭；未部署、未推送、未操作真实播放器或用户桌面。剩余 P2 iPhone/Safari 真机跨设备验证待用户方便时配合，详见[直连交接](LAN_DIRECT_HANDOFF.md)与[测试记录](TESTING.md)。

> **2027-01-01 局域网直连实验交接。** 在本目录 codex/mobile-remote-review 分支继续，先读[详细修复方案](LAN_DIRECT_HANDOFF.md)。c696110 和 8ccbbc2 仅在本地，直连默认关闭。优先复现慢回读时回执延迟，保留原云端路径。

> **2027-01-01 手机遥控器授权恢复修复已发布。** 以 v0.4.5 隔离构建，修复提交 7ca82fd，开发分支同步 c325111。正式 orange-remote-staging 当前 100% 为 bd8ff460-3ac5-48dd-a628-79d50120af5d，回退点 d709e5c6-9f80-4d54-bc90-51ff5e2b46d0。仅改变手机会话恢复流程，未改云端代码、设备库、授权期限和客户端，未推送 Git。详见[路线图](ROADMAP.md)。

> **2026-12-26 0.4.5 已正式发布**。见[发布、线上验证与回退记录](RELEASE_0.4.5.md)。在 `H:\OrangeRemote-0.4.5` 继续维护。新电脑自动登记已开启，管理入口关闭，保留原设备库和官网首页。当前安装的 0.4.3 未替换。下方本地候选状态为历史记录。

> **2026-12-26 接手入口**：在 `H:\OrangeRemote-0.4.5` 的 `feat/automatic-enrollment` 继续。客户端候选源为 `18adf6a`，云端还需包含 `fdbf5fa`。本轮[隔离安装、更新与云端复核](TESTING.md)已完成，正式配置中登记与管理开关均关闭。`orange-remote-staging` 是正式服务。未经所有者授权不部署、不推送；若获准，先验证云端兼容旧身份及新登记，再发行 0.4.5，最后更新当前官网，不混入另一工作树的首页改版。

> **2026-12-21 自动登记 0.4.5 已完成本地交付准备，尚未正式发行**：当前分支 `feat/automatic-enrollment`，基于干净正式主线 `98c724e`，功能提交 `80536c4`、恢复入口修复 `18adf6a`。0.4.5 更新 EXE 和安装器已从这两个提交构建；摘要、回归结果及安装验收限制见 [自动登记交接](AUTOMATIC_ENROLLMENT.md)。原自动登记候选目录和海岸主题官网工作区均保留独立。正式云端仍关闭登记，未推送、部署或更新官网。下一步须先审查/批准正式发布，再按自动登记交接中的顺序执行；当前运行的本机 0.4.3 未被安装器替换。

> **2026-12-14 已正式发布 0.4.4，历史已替换**：从清理后的 `H:\OrangeRemote-release-0.4.4` 发布，`main`/原云端分支及两个旧标签使用清理历史，`v0.4.4` 为 GitHub Latest，四附件摘要一致。原 0.4.3 更新器通过正式 Worker 完整下载并验证 0.4.4，隔离替换/回滚通过，原授权配置逐字节未变；匿名接口仍401/维护404，未部署云端或改DNS。官网代码与本地预览下载链接已更新，独立官网未上线。见[发行记录](RELEASE_0.4.4.md)。旧 SHA 缓存仍需 GitHub 平台清除，私密工单待单独授权；原工作区/离线备份含旧历史，后续勿从其推送或合并。下面“未发布/不推送”均为当时的历史阶段。

> **2026-12-12 所有者已授权 MIT / 本地安全修复**：分支 `codex/public-release-hardening`，见 [本地修复记录](PUBLIC_RELEASE_HARDENING.md)。自有代码 MIT；0.4.4 候选迁移 .NET 10.0.16、移除无用旧依赖、EXE 嵌入适用许可并提供设置入口。根/官网 audit 0，桌面42/云21/协议41/旧后端54/原生4/官网13通过，完整旧/新 EXE 隔离替换和回滚通过。正式仍 0.4.3；没有推送或部署。历史只在独立本地镜像 `H:\OrangeRemote-public-clean.git` 清理，原仓库/私有备份保留供恢复，不能混回公开历史。下一步是审查本地清理映射、候选包及剩余验收边界，再由所有者授权远端清理/新版本发布；不创建新发行仓库/R2。

> **2026-12-12 公开源码/下载审计，本地未推送**：分支 `codex/public-release-audit`，详见 [审计报告](PUBLIC_RELEASE_AUDIT.md)。检查发现仓库原已公开；本轮未改可见性、历史、正式服务或发行附件。97 个提交对象/963 个 blob、全部远端分支标签、2 个发行6附件完成检查；当前没有 Actions runs/artifacts。无确认真实 Token 泄露，但旧隐私截图、私人提交邮箱、旧 .NET/依赖安全公告及安装包许可声明缺口仍需处理。当前树移除隐私图并脱敏示例，官网改公开 GitHub 下载和折叠校验；MIT 只提供草案，UNLICENSED 未改。下一步先由所有者决定历史隐私范围及 MIT，再处理安全/许可补丁并审查推送发布；不要据下载页已做好就宣称发行安全全部通过。

> **2026-12-12 官网首页重设计，未部署**：按所有者最新视觉反馈，只保留首屏双端互动/四功能/静态三步/页脚，重新组织留白、比例和摄影封面。分支 `codex/homepage-refinement`，基线 `9768af6`；五个路由与下载/版本数据保留，软件业务与正式 PWA 不改。见 [最新官网交接](../site/HANDOVER.md)、[整页截图与实际检查](evidence/homepage-20261212/README.md)。此前一轮收尾不代表当前首页仍采用大而全的布局。

> **2026-12-12 官网接续开发**：独立 `site/` Astro 静态五页，分支 `codex/website-finish`，原工作已保留提交 `95c73db`。本轮完成导航/演示可访问性、对比度、320px 页头、脚本失败显示、域名元信息及内容核对。见 [官网交接](../site/HANDOVER.md)、[验证与截图](evidence/site-20261212/README.md)。尚未部署，独立官网域名待确认；现有正式 PWA/云端/桌面均未改，不能覆盖 `music.orangestar.asia`。

> **2026-12-11 手机 UI 已正式发布**：所有者授权后，从 `codex/pwa-ui` 的 `e3a007c` 部署至正式域名，Worker `ca6353b8-084d-463e-9886-2b67f9dc3d50`。HTML/JS/CSS/品牌图/SW 与本地构建字节一致，健康 200，匿名会话 401，维护入口 404。桌面仍 0.4.3，同一 DO/设备授权沿用，DNS 配置不改。见 [截图及发布记录](evidence/pwa-ui-20261211/README.md)、TESTING 1.40/1.41；iPhone 真机反馈待所有者补验，不要为 UI 更新解绑。后续发布先核对本提交，勿直接从未合并 UI 的旧工作树重发旧资源。

> **当前目标与规划（2026-12-11）**：供个人及少量朋友使用，以够用、稳定、美观、易安装、低维护为目标。执行[短期开发路线](SHORT_TERM_PLAN.md)，竞品仅作参考，增强暂不开展。
> **正式云端已收尾，0.4.3**：先读 [CLOUD_MIGRATION.md](CLOUD_MIGRATION.md) 当前状态与 [INSTALLATION.md](INSTALLATION.md)。正式程序在 `%LOCALAPPDATA%\Programs\Orange Remote`，原身份/授权保留，维护入口关闭，所有者确认正式 iPhone 主屏幕打开即用。下方本地 Node/Tunnel、旧版本与迁移中断记录属于历史；不要按其重启旧服务或重新注册身份。

> 面向接手开发的 AI / 工程师。**更新于 2026-12-11**（Orange Remote，正式程序 0.4.3）。
> 目标：看完本文即可独立继续开发与运维，无需重读全部历史对话。

> **2026-12-11 定时增强与固定播放器，已应用 0.3.2**：手机新增 1–180 分钟自定义、成功确认后记住上次时长、
> 计时中“再加 10 分钟”；延长在电脑端按原截止时间计算，最多剩余 180 分钟。计时独立于网络，活动期间定期上报真实剩余时间。
> 设置可固定现有 SMTC 播放器或跟随系统。已实机固定网易云，正常重启后保留；目标消失时等待，不回退控制其他应用。
> 固定目标的切歌使用该会话 SMTC 指令。桌面 37、协议 41、后端 53、定时服务链路 5、浏览器 11 项通过。
> **当前网易云实际版本 3.1.45.205680**：暂停和播放时循环能力 false、状态 null、进度能力 false、时间轴 0。
> Orpheus 有单向控制线索但缺少本机可靠读回，**单曲循环/进度拖动本轮未交付**；未安装插件或发出无法恢复的模式变更。见 TESTING 1.37。

> **2026-12-11 剪贴板后续复查：0.2.4 已实际复制成功**。同一运行进程普通鼠标点击、随后自动化点击均成功，
> 独立读回与页面诊断内容一致；独立 STA 程序的 WPF / WinForms 写入及跨进程读回也成功。此次未改产品代码或系统设置。
> 之前的 `0x800401D0` 是当时真实失败，但仅凭该错误不能判定持续被其他应用占用或 WPF 缺陷；具体触发源仍未定位。
> 已知问题请以此后续结果为准，不能将下文历史失败记录解读为当前复制仍不可用。见 TESTING 1.36。

> **2026-12-11 桌面状态与文案全面复核，已应用 0.2.4**：区分未读取、无会话、缺少元数据和历史授权记录；
> 概览和托盘共用真实状态文案，循环/随机分别描述；入口检查带时间，不推断手机可用或服务进程死亡。
> 二维码有效期与操作反馈分开，清除换码后的旧图；诊断区分运行地址与重启后地址，复制失败如实提示并短暂重试。
> 桌面 **34** 组通过，三页实际检查记录及覆盖边界见 TESTING 1.35。原身份/唯一授权、正式自启路径和后端进程保持不变。
> 实机剪贴板持续返回 `CLIPBRD_E_CANT_OPEN`，重试未成功；失败可见、按钮恢复、客户端继续运行，未冒充复制成功，也未强制操作其他进程。

> **2026-12-11 能力文案修正，已应用 0.2.2**：无播放会话不能把全 false 写成“全部不支持”。
> UI 改为依据完整快照区分“尚未检测到”和“当前播放器未提供”，音量说明也去掉绝对化措辞。
> 桌面 29 组通过，包哈希和原身份/唯一授权核对通过；见 TESTING 1.34。改动只在 UI 呈现层。

> **2026-12-11 桌面 UI 重构**：正式客户端已应用 **0.2.1**，品牌为 Orange Remote，保留 WPF。
> 概览/设备/设置重排、深色绿色强调、统一线性图标/控件/确认框、可缩放窗口框架；高级连接与诊断默认折叠。
> UI 规范见 DESKTOP_UI.md，检查见 TESTING 1.33。源码修改限桌面 UI 和品牌资源，底层业务与手机/服务端未改。
> 真实窗口主要检查在 0.2.0 预览完成；最终 0.2.1 补原行复用并经构建、28 组桌面检查与安装运行核对；会话中断后未继续鼠标键盘检查。
> 开机启动恢复为正式 exe，原设备身份和唯一手机授权保留，后端进程不重启。多屏/其他 DPI 留待自然使用反馈。

> **0.1.8 封面后续发现**：合唱歌曲可能仍为 135px；实际《坏女孩》SMTC 只报「徐良」，缓存报「徐良/小凌」，旧匹配漏掉。
> 已在运行客户端 **0.1.9** 兼容其中一位歌手的精确匹配，仍核对唯一 URL 与图像；同一首已只读实测 1024px，桌面回归 28 组通过，见 TESTING 1.32。
> 安装时已自然播放到《对的人》；其实际封面 1024px，本机/公网均 200 且字节一致，原设备身份和唯一授权不变。
> 此缺陷无法靠手机重新进入解决，保留原授权即可。

> **2026-12-10 后续更新**：运行客户端已更新至 **0.1.8**，包含高清封面和 0.1.7 的授权列表整理。历史 6 份离线授权已备份后撤销，保留唯一常用授权及原凭证。
> 网易云自己的播放列表缓存提供原图，须精确匹配元数据并核对 SMTC 图像；已只读实测 **135px → 1024px**，失败保留原图。
> 通用循环/随机命令与界面已接入，**当前网易云仍不支持这两项控制**，不得声称手机单曲循环已可用；仅有对应能力且真实状态可读才显示。
> 桌面 27、协议 39、后端 53、局部刷新/模式浏览器 8、授权服务 3 组通过。具体限制和证据见 TESTING 1.30 / 1.31。
> 实例复核：单一客户端进程，exe 哈希与 0.1.8 包匹配；实际封面 **768×768、133724 字节**，本机/公网均 200 且字节一致；原设备身份及唯一手机授权不变。

> **2026-12-10 前次状态**：运行实例已通过内置更新升级至 **0.1.6**，原设备身份校验一致，本机/公网健康均 200。
> 配置采用同目录临时写入、落盘后替换及 `config.json.bak` 有效备份；损坏先恢复，身份无法确认时停止而不重新注册。
> 更新支持取消/重试，检查 15 秒、下载总计 10 分钟、连续 30 秒无数据超时；仅回收已识别工作文件，保留最近回滚副本。
> PWA 缓存外壳 2 秒回退、8 秒中止挂起导航，HTML 与主 JS/CSS 一致缓存；控制页原位更新，保留封面、焦点和音量拖动。
> 桌面 17、弱网浏览器 11、局部刷新 7、扫码 4、授权恢复 5 项通过；协议 36、后端 51 与类型检查通过。见 TESTING 1.29。
> 本次安装遭遇 C 盘满，项目旧更新缓存已保留迁至 `.temp/archived-updates/`（H 盘）后升级成功；未清理其他应用数据。
> iPhone 真机体验留待日常使用反馈；长期稳定性和 20 次延迟专项仍按所有者决定暂缓。

> **2026-12-09 修复「重启后手机打不开、点一次二维码才行」**：真实原因是开机后 Wi-Fi 处于受限连接、
> 系统 DNS 不可用，cloudflared 连边缘地址都解析不了，反复失败近两小时（日志 17:43→19:38）；
> 桌面端连的是 127.0.0.1 所以一直显示「已连接」，用户看不出问题在隧道。
> 现已：启动器做 DNS 预检 + 按 `cloudflared_tunnel_ha_connections` 看门狗（90 秒无连接即重启）；
> 移动端 5xx 回退外壳、握手 8 秒超时自动重建；桌面端服务状态页新增「手机入口」正常/不可达指示。
> 验证与证据见 TESTING 1.28。**点二维码与该故障无因果关系**（只向本机申请一次性码）。

> **2026-12-08 后续修复**：已复现并修复「新窗口连接导致旧窗口清空共用授权」。
> 同一授权现允许多窗口共存；新二维码**不按时间过期**（仍一次性、换码作废旧码）。
> 安装信息生成可撤销的个人启动入口，空存储新容器也能恢复原授权。
> **旧主屏幕图标需从 Safari 已连接页面重新添加一次**；浏览器回归已过，所有者已真机确认新图标打开直接可用、无需输码。
> 下文历史「5 分钟」「Safari/主屏幕各绑一次」以本更新及 TESTING 1.25 为准。
> **实例更新已生效**：自动重启被策略拦截后，所有者手动运行 `scripts/apply-local-recovery-update.ps1` 完成更新。
> 已复核 exe 哈希、本机与公网入口、两个守护任务、原 5 条 iPhone 授权及新二维码的「不会自动过期」提示。
> iPhone 主屏幕免输码打开已确认；飞行模式恢复、长期留存仍待专项复验。详细记录见 TESTING 1.25。

---

> **2026-12-08 最新易用性更新**：运行客户端已通过内置更新从引导版 0.1.1 升到 **0.1.3**，
> 后端更新接口已载入，公网网页也为新构建。设置可检查/安装更新、查看真实版本、复制不含凭证的诊断、正常退出及手动清理空白预览。
> 新更新包用 `npm run package:desktop:update` 生成（先递增 csproj 三段版本，版本不可覆盖），支持校验与启动失败回滚。
> 网页原「扫码绑定」只有输码入口，现在补了相机和图片 QR 解码；浏览器 4 项通过，iPhone 实际相机未验。
> 更新重启后实际 Ctrl+Alt+Tab 只有正常主窗口，无新增空白预览；不能宣称 Windows Shell 历史残留永不复发。
> **所有者决定暂缓**长期稳定性与固定域名 20 次延迟专项复测，先日常使用、有反馈再修；不要继续索要这些人工测试。
> 定向检查、运行证据与限制见 TESTING 1.27；更新接口与本地管道见 API 1.5 / DEVELOPMENT 13。

## 1. 一分钟了解项目

**做什么**：手机扫码控制电脑上的音乐播放。手机端是网页 PWA（无需装 App），
电脑端是 Windows 客户端，中间经中转后端转发指令与状态。

**核心约束（不可妥协的产品底线）**

| 底线 | 含义 |
| --- | --- |
| 免公网 IP / 免自部署 | 桌面端**主动出站**连后端，用户无需端口映射、VPN |
| 免注册扫码 | 扫码即用，不需账号 |
| 严禁乐观更新 | 状态以**桌面端实机读取**为唯一事实来源；手机端不得本地改状态 |
| 严禁造假数据 | 播放器不支持的能力（如进度）界面直接不渲染，不以假数据占位 |
| 安全隔离 | 凭证不硬编码、指令白名单、授权可即时撤销 |

**当前阶段（2026-12-08）**

- 第 1 阶段核心闭环已用**真机跨网**跑通（iPhone、iOS 26、蜂窝网、微信内）。
- **固定入口已上线**：`https://music.orangestar.asia`（named tunnel + Cloudflare DNS），不再依赖每次换域名的临时隧道。
- **开机自启已上线**：隧道与后端由计划任务在系统启动时运行并自带守护；桌面客户端已勾选「开机自动启动」。
- **凭证双份存储**：localStorage + 服务端 Cookie（应对 iOS 独立窗口存储被回收）。
- **连接提速**：入口预建 WebSocket，握手与页面加载并行。
- 待办主要是**真机复验**（凭证恢复、连接提速观感）与 Android 覆盖。

**所有者明确要求（必须遵守）**

| 要求 | 说明 |
| --- | --- |
| 调试期间系统音量**不得超过 2** | 需要调音量时先读当前值，避免抬高 |
| 严禁乐观更新与造假数据 | 手机端只能依据桌面端上报的真实状态更新界面 |
| 临时隧道**不得作为验收/生产环境** | 429 限流、帧丢失、跨境高延迟 |
| 外部推送、付费服务、账号注册、**系统级改动**需先获得同意 | 本地 Git 提交、构建、测试可自主进行 |

---

## 2. 技术栈（已确定，勿重新选型）

| 模块 | 技术 | 路径 |
| --- | --- | --- |
| 协议 | TypeScript（跨端共享，含运行时校验） | `packages/protocol` |
| 后端 | Node.js + TypeScript + `ws` + SQLite（better-sqlite3） | `apps/server` |
| 桌面端 | C# / .NET 8 WPF（Windows 10 19041+） | `apps/desktop` |
| 移动端 | Vite + TypeScript PWA（无框架） | `apps/web` |
| 运维脚本 | Node 启动器 + PowerShell 注册脚本 | `scripts/autostart/` |
| 工具 | PowerShell / Node 脚本 | `tools/` |

**Monorepo**：npm workspaces。`npm install` 在仓库根目录执行。

---

## 3. 立即上手

### 3.1 环境准备

```bash
npm install                      # 根目录，安装全部 workspace
npm run build                    # 构建 protocol / server / web
```

需要：Node 22（**服务端固定用 `H:\tools\node22`，见 3.7**）、.NET SDK 8.0.x、Windows 10 19041+。

### 3.2 启动后端（开发）

```bash
npm run build                    # 首次需要
npm run start:server             # 推荐方式：自动处理路径、端口与报错
```

**当前生产用法（固定入口）**：

```bash
npm run start:server -- --public-url https://music.orangestar.asia
```

**不要再用** `NMRC_WEB_ROOT=/path/... node dist/index.js` 这种写法：
仓库路径含空格时会被 shell 拆开；PowerShell 下 `VAR=值 node ...` 也不合法。
启动器 `scripts/dev-server.mjs` 用程序设置环境变量与绝对路径，并会明确提示
端口占用、缺少产物、依赖未安装。

> 另外，后端入口自身曾有一个**路径含空格就静默退出**的缺陷：
> 用 `import.meta.url.endsWith(argv[1])` 判断是否直接运行，而 URL 中空格是 `%20`，
> 判断恒为 false，进程以 0 退出且无报错。已改为 `pathToFileURL` 比较，
> 并在启动器加了健康检查兜底（详见 TESTING 1.11）。

启动器参数与默认值：

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `--port` / `--host` | 8787 / 127.0.0.1 | 监听地址 |
| `--public-url` | `http://127.0.0.1:8787` | 二维码基址，跨网填公网域名 |
| `--token` | `dev-local-token` | 设备注册令牌；传空串禁用注册 |
| `--db` | `apps/server/data/dev.sqlite` | SQLite 路径（绝对化） |
| `--no-build` | 关 | 跳过构建 |

### 3.3 启动桌面端

```powershell
$env:NMRC_REGISTRATION_TOKEN = "dev-local-token"
dotnet run --project apps/desktop
# 或直接运行 artifacts/desktop-win-x64/Nmrc.Desktop.exe（自包含单文件）
```

首次启动会注册设备并把凭证写入 `%APPDATA%\Nmrc\config.json`。
**删除该文件即可重新注册**（调试时常用）。

### 3.4 运行测试

```bash
npm run test --workspace=@nmrc/protocol    # 36 项
npm run test --workspace=@nmrc/server      # 42 项（含 /api/binding/persist 4 项）
```

> 服务端测试脚本曾经是坏的（构建 `dist/test` 而产物在 `dist-test`，实际跑 0 个用例），
> 已改为 `tsc -p tsconfig.test.json && node --test "dist-test/test/*.test.js"`。

### 3.5 真实联调流程（关键）

自动化脚本无法替代真实播放器验证，流程如下：

1. 启动后端与桌面端（网易云音乐需登录并播放）。
2. 用 `tools/probe/click-client.ps1` 点击客户端「设备管理」→「生成二维码」。
3. 用 `tools/probe/read-client-text.ps1` 读出绑定码（**不要靠截图识别**）。
4. 跑验证脚本：

```bash
# 同机验证（后端须在 127.0.0.1:8787）
node apps/server/test/verify-real-client.mjs <绑定码>

# 跨网验证（需先起隧道）
node apps/server/test/verify-tunnel.mjs <隧道域名> <绑定码>

# 稳定性测试（每项 N 次，经隧道）
node apps/server/test/stability-test.mjs <隧道域名> <绑定码> 20

# 稳定性测试（本机直连对照，隔离链路延迟）
node apps/server/test/stability-test.mjs ws://127.0.0.1:8787/ws <绑定码> 20
```

> **绑定码是一次性的**，每个脚本跑一次就要重新生成，有效期 5 分钟；
> 生成新码会作废同一台电脑上尚未使用的旧码。

### 3.6 跨网隧道（固定入口，当前在用）

- 隧道名 `nmrc-orangestar`，ID `12811f1d-28b9-4185-a8b2-3fdc74b3f6eb`。
- 配置：`%USERPROFILE%\.cloudflared\config.yml`（入口 `music.orangestar.asia` → `127.0.0.1:8787`）。
- DNS：CNAME `music` → `<tunnelID>.cfargotunnel.com`（proxied）。

```bash
# 手动启动（排查用；日常由计划任务托管）
cloudflared tunnel --config "%USERPROFILE%\.cloudflared\config.yml" --no-autoupdate --protocol http2 run nmrc-orangestar
```

**两个必须记住的点**

1. **参数位置**：`--config` / `--no-autoupdate` / `--protocol` 都属于 `tunnel` 命令，
   必须写在 `run` 与隧道名**之前**。写成 `tunnel run <名字> --config …`
   会报 `accepts only one argument` 并直接退出。
2. **必须 `--protocol http2`**：本网络 QUIC（UDP 7844）不稳定——预检报 `QUIC connection failed`，
   连接反复重试，域名返回 Cloudflare **1033**。加 http2 后 4 条连接立即建立。

**cloudflared 不走系统代理**：`tunnel create/list` 在本机会超时。
需要调 Cloudflare API 时，用 `%USERPROFILE%\.cloudflared\cert.pem` 里的 API Token + `curl`（代理 `127.0.0.1:7078`）。

> 临时隧道（`cloudflared tunnel --url http://127.0.0.1:8787 --protocol http2`）只用于验证，
> **不得作为验收/生产环境**。

### 3.7 开机自启（当前在用）

| 组件 | 方式 |
| --- | --- |
| 后端 | 计划任务 `NMRC-Server`：SYSTEM、系统启动时运行；`scripts/autostart/run-server.mjs` 拉起并守护 |
| 隧道 | 计划任务 `NMRC-Tunnel`：同上；`scripts/autostart/run-tunnel.mjs` 拉起并守护 |
| 桌面客户端 | 自带「开机自动启动」勾选框（写 `HKCU\...\Run` 的 `NmrcRemoteControl`） |

```powershell
# 注册 / 更新（需管理员）
powershell -ExecutionPolicy Bypass -File scripts\autostart\register-tasks.ps1
# 卸载
powershell -ExecutionPolicy Bypass -File scripts\autostart\register-tasks.ps1 -Remove
# 安装/更换服务端 Node（默认 v22.23.5 → H:\tools\node22）
powershell -ExecutionPolicy Bypass -File scripts\autostart\install-node.ps1
```

**要点**

- 任务在会话 0 运行：**没有控制台窗口、不需要登录**；日志在 `logs/server.log`、`logs/tunnel.log`。
- **自愈由启动器负责**，不是计划任务：实测计划任务的「失败时重启」对手动启动的运行不生效
  （退出码 `0x1` 也不重启）。启动器在子进程退出后按退避（2 s 起，上限 30 s）重新拉起，
  实测强杀后约 3–4 秒恢复。
- **服务端 Node 已固定**为 `H:\tools\node22\node.exe`（v22.23.5，版本记在 `.nvmrc`）。
  原因：better-sqlite3 按 Node 22（ABI 127）编译，而 `H:\tools\node` 是 Node 24（ABI 137），用错直接启动失败。
  启动器会实测「能否打开内存库并执行查询」来选 Node——**只 `require` 包名会假阳性**。
- 环境变量覆盖：`NMRC_NODE`、`NMRC_PUBLIC_URL`、`NMRC_PORT`、`NMRC_CLOUDFLARED`、
  `NMRC_TUNNEL_NAME`、`NMRC_TUNNEL_CONFIG`、`NMRC_TUNNEL_PROTOCOL`、`NMRC_TUNNEL_METRICS`、
  `NMRC_TUNNEL_DNS_PROBE`（诊断用）。
- **隧道健康判定**：启动器固定 `--metrics 127.0.0.1:20247`，每 15 秒读
  `cloudflared_tunnel_ha_connections`；连续 90 秒为 0 就重启 cloudflared 并 `ipconfig /flushdns`。
  启动前还会用 `dns.lookup('region1.v2.argotunnel.com')` 判断系统 DNS 是否可用，
  不可用则退避等待（5→10→20→60 秒），避免开机时 Wi-Fi 受限导致的无意义重启。

### 3.8 手机绑定（含 iOS 两个容器）

1. 电脑端「设备管理」→「生成二维码」，得到一次性绑定码（5 分钟有效）。
2. 手机用 **Safari** 扫码（或手输 18 位码）→ 进入控制页。
3. Safari 分享 → **添加到主屏幕**（生成新图标）。
4. 打开新图标 → 会要求再绑一次（**iOS 的 Safari 与主屏幕图标是两个独立存储容器**，
   互相看不到凭证）→ 用**第二个码**再绑一次。

两个码要分两轮给：生成新码会作废同一台电脑上尚未使用的旧码。

---

## 4. 架构要点

### 4.1 数据流

```
手机 PWA ──WSS──> 后端 <──WSS── 桌面客户端
                      │
                 SQLite（设备/绑定）
```

- 桌面端**主动出站**连接，这是免公网 IP 的关键。
- 后端只做鉴权、绑定、转发，**不保存播放状态**（内存缓存最近一帧）。
- 指令路径：手机 → 后端 → 桌面端执行 → 桌面端读实机 → 上报 → 后端 → 手机。

### 4.2 关键设计决策（勿轻易改动）

| 决策 | 原因 |
| --- | --- |
| 状态由桌面端单向上报 | 保证「手机收到的状态 = 实机状态」，杜绝乐观更新 |
| 能力标志随状态上报 | 播放器不支持的能力（如进度）移动端据此**不渲染控件** |
| 指令执行后多次复查状态 | 播放器响应有延迟（切歌实测 >2 秒），读一次会拿到旧值 |
| `mobile.state.request` 协议 | 移动端连接后需主动拿基准状态，否则只能被动等变化 |
| 服务端 `seq` 仅丢弃更小值 | 指令后同 seq 的状态必须转发，否则手机看不到变化 |
| 桌面端重新握手时清空状态缓存 | 客户端重启后 `seq` 从 0 计数，旧缓存的高 `seq` 会把新状态全部丢弃，导致手机状态永久冻结（已实测复现并修复） |
| `error` 字段允许 `null` | 桌面端成功时序列化为 null，曾导致结果无法回传 |
| 封面 MIME 规范化 | 网易云返回 `image/jpeg,image/jpe,image/jpg`，白名单会拒 |
| 指令白名单 | 未识别指令一律拒绝，不做「尽力执行」 |
| 服务端同源托管 PWA | 隧道只需暴露一个端口 |

### 4.3 播放器适配器

`apps/desktop/Players/IPlayerAdapter.cs` 定义统一接口。
**新增播放器只需实现该接口**，核心系统无需改动。

已实现：`SmtcPlayerAdapter`（基于 Windows SMTC + 全局媒体键）。
**不要为单个播放器写专用代码**——先看它是否注册了 SMTC 会话。

### 4.4 绑定凭证与耐久

- 凭证双份：手机 `localStorage` + 服务端 `Set-Cookie`（`nmrc_binding` / `nmrc_device`）。
  手机端 `loadBinding()` 顺序为 localStorage → Cookie，命中 Cookie 时写回 localStorage。
- 服务端 `POST /api/binding/persist`（`Authorization: Bearer <bindingToken>`）：
  校验令牌有效且未撤销后写 Cookie（`Max-Age` 一年、`SameSite=Lax`、对外 https 时 `Secure`）。
  **该 Cookie 不参与鉴权**——服务端只认 WebSocket 握手里显式提交的令牌，因此不扩大 CSRF 面。
- 服务端写的 Cookie 不属于「脚本可写存储」，不受 iOS ITP 7 天上限约束。
- 解绑 / 被撤销 / 致命错误会**同时清** localStorage 与 Cookie，不会从 Cookie 复活已撤销令牌。

### 4.5 连接建立（预建 WebSocket）

入口 `index.html` 的内联脚本在解析初期就预建 WebSocket（仅在已有凭证或带 `?pair=` 时），
与页面其余资源并行；主 bundle 的 `RemoteClient` 接管这条连接，
**接管时若连接已打开则立即补发 `mobile.hello`，不再等 `onopen`**。
`?server=` 覆盖源时不预连。

---

## 5. 已验证结论（勿重复验证）

详见 `doc/TESTING.md`，此处只列结论。

### 5.1 网易云音乐 3.1.43.205627

| 能力 | 状态 |
| --- | --- |
| SMTC 会话 | **播放时正常注册**，歌名/歌手/封面/播放状态可读 |
| 播放 / 暂停 / 上一首 / 下一首 | **可用**（全局媒体键注入实测生效） |
| 封面缩略图 | **可取**（约 2-5 KB） |
| 播放进度 | **不支持**（`IsPlaybackPositionEnabled=False`）→ 界面不渲染进度条 |
| 播放模式（随机/循环） | **不支持** → 界面不提供入口 |
| 专辑信息 | **未上报** → 界面容忍缺失 |
| 播放器独立音量 | **不可控** → 首版控制 **Windows 系统主音量**，界面明确提示 |
| 本地端口 20017 | **是内部 IPC**，不可用作控制通道（已排除） |

### 5.2 端到端实测

| 项 | 结果 |
| --- | --- |
| 同机回环全链路 | 通过，指令到实机状态 **71 ms** |
| 跨网（cloudflared 隧道） | 通过，指令到实机状态 **672 ms**（达标 1 秒目标） |
| 移动端三视口 | iPhone 390×844 深/浅、Android 360×640 均通过 |
| 能力降级 | 移动端确认无进度条、无播放模式按钮 |
| 解绑后拒绝 | 返回 `BINDING_REVOKED` |
| 路径穿越防护 | `/../../package.json` 返回 SPA index.html，未泄露文件 |
| 20 次稳定性（本机直连，精确指令） | 暂停 **20/20**（avg 36 ms）、切歌 **20/20**（avg 154 ms）、音量 **20/20**（avg 72 ms） |
| 20 次稳定性（跨境隧道，精确指令） | 暂停 **20/20**（avg 436 ms）、切歌 **20/20**（avg 666 ms）、音量 **20/20**（avg 538 ms，max 994 ms） |
| 早期口径（`playPause` 切换键） | 本机暂停 15/20、隧道暂停 14/20 —— 慢在媒体键处理，已废弃，见 TESTING 1.3 的更正 |
| play/pause 精确语义 | 通过：重复下发不反向；暂停态 play 72 ms、播放态 pause 1157 ms |
| 客户端重启后状态一致性 | 通过：`seq` 606 → 1 重置后仍持续上报（修复前会永久冻结） |
| 断线重连与会话恢复 | 通过：后端中断 12 秒后客户端约 10 秒重连；原令牌 `mobile.hello` 免重扫 |
| 200–280 ms RTT 弱网 | 切歌 19/20、音量 20/20 达标；暂停 16/20，**与链路无关**（播放器回写节奏） |
| 90 秒长断网 | 通过：约 3.5 秒重连，令牌恢复会话（seq 1525） |
| iOS 主屏幕独立窗口 | 绑一次后从图标打开直接进控制页（TESTING 1.20） |

### 5.3 运维侧（2026-12-08 新增）

| 项 | 结果 |
| --- | --- |
| 固定入口 | `https://music.orangestar.asia` 的 `/api/health` 与首页均 200；隧道 4 条 http2 连接 |
| 开机自启 | 两个计划任务 `Running`；强杀后端/隧道各约 3–4 秒自动拉起 |
| 固定 Node | `H:\tools\node22` v22.23.5，实测可打开 better-sqlite3 内存库（ABI 127） |
| 凭证双份存储 | 服务端 4 条单测通过；公网冒烟：无令牌 / 错误令牌 / 已撤销均 401 |
| 连接分环节耗时 | 首页冷开 1.13–1.24 s；WS 握手 0.83–0.85 s；hello 首包 +0.38 s |
| 清理测试绑定 | 61 条测试记录已撤销，4 条 iPhone 保留；备份 `apps/server/data/dev.sqlite.bak-20261208T083333` |

---

## 6. 未完成 / 待办

### 6.1 高优先级

| # | 任务 | 说明 |
| --- | --- | --- |
| 1 | **真机复验凭证恢复** | 新域名下 Safari 与主屏幕图标各绑一次 → 开飞行模式 → 再打开图标，应直接进控制页（Cookie 备份是否生效） |
| 2 | **确认连接提速观感** | 从图标打开到「已连接」是否明显缩短 |
| 3 | **Android 真机** | 目前只验了 iPhone |
| 4 | **固定域名下稳定性复核** | 复跑 20 次，确认 1 秒余量 |

### 6.2 中优先级

| # | 任务 | 说明 |
| --- | --- | --- |
| 5 | 断线重连压测 | 短时中断（12 秒）与 90 秒已验证；分钟级与弱网抖动未覆盖 |
| 6 | QQ 音乐兼容性 | 项目所有者确认本轮不装，顺延 |
| 7 | 生产化 | 固定入口已具备；正式对外仍需备案与自有服务（见 `DEPLOYMENT.md`） |
| 8 | 打包分发 | 自包含单文件 exe 已可运行；安装包与代码签名未做（需证书决策） |

### 6.3 已知限制

- iOS 的 Safari 与主屏幕图标是两个存储容器，**首次需要各绑一次**（之后不再要求）。
- 服务端 Node 受 better-sqlite3 的 ABI 约束；换大版本 Node 需 `npm rebuild better-sqlite3`。
- 已撤销的绑定记录仍留在库里（带 `revoked_at`），只是不显示在列表。
- 桌面端「设置」页的服务器地址修改后需重启客户端生效。

---

## 7. 踩坑记录（省时间）

| 坑 | 解决 |
| --- | --- |
| 启用 WinForms（托盘）后与 WPF 命名空间冲突（`Application`/`MessageBox`/`Brush`/`Clipboard`/`Button`） | 关闭 `ImplicitUsings`，对 WPF 类型显式别名 |
| `Add-Type` 内联 .NET 代码被安全策略拦截 | 写成独立 `.ps1` 文件再执行 |
| **PowerShell 5.1 解析无 BOM 的 UTF-8 脚本出错** | 中文注释会吞掉引号导致解析错位；`.ps1` 用 **UTF-8 BOM + CRLF**（或全 ASCII） |
| 探测子进程时 stderr 被当成终止错误 | `$ErrorActionPreference='Stop'` 下要临时放宽 |
| 测试脚本 `wait` 未遵守起始位置 | 旧消息会命中新等待，导致取到过期基准；已统一修复 |
| `expect` 闭包引用可变变量 | 回调执行时变量已更新，条件永不成立；改为捕获快照副本 |
| 客户端只在状态**变化**时上报 | 静止时移动端拿不到基准，故新增 `mobile.state.request` |
| 测试脚本不回应 `ping` | 服务端 25 s 心跳、50 s 未回 `pong` 即断开；长测必然断线，曾被误判为「隧道断连」。四个测试脚本已补 `pong` |
| 暂停耗时三档离散（45/650/1170 ms） | **已更正**：那是 `playPause` 切换键的路径。改用精确 `pause` / `play` 后本机 36 ms、隧道 436 ms |
| 用「切换键」测出来的延迟不能归因给播放器 | 必须区分 `playPause`（媒体键，慢）与 `play`/`pause`（SMTC 精确接口，快） |
| quick tunnel 不可用于验收 | 边缘节点在 LAX，RTT 300–400 ms；`/api/health` 3.26 s、WS 帧约 50 s 后丢失，并有 429 限流 |
| 仓库路径含空格时后端静默退出（退出码 0、无报错） | 入口改用 `pathToFileURL` 比较，启动器加 `/api/health` 就绪探测 |
| PowerShell 下 `NMRC_PORT=… node …` 不生效 | 用 `npm run start:server -- --port …` |
| **cloudflared 参数位置** | `--config` / `--no-autoupdate` / `--protocol` 属于 `tunnel` 命令，必须在 `run` 与隧道名之前 |
| **隧道 QUIC 断连 / 域名 1033** | 强制 `--protocol http2`（启动器默认已带） |
| **cloudflared 不走系统代理** | API 调用超时；改用 `cert.pem` 内 API Token + `curl`（代理 `127.0.0.1:7078`） |
| **better-sqlite3 与 Node ABI 绑定** | 模块按 Node 22 编译，Node 24 会启动失败；固定 `H:\tools\node22` |
| **探测原生模块只 `require` 会假阳性** | 必须在内存库上真正执行一次查询（原生绑定首次实例化才加载） |
| **计划任务「失败时重启」对手动启动的运行不生效** | 自愈放在启动器里（退避重启） |
| **创建 Windows 服务被安全策略拦截** | `sc create` / `cloudflared service install` / `wscript` / `cmd` 作为任务动作都可能被拦；改用计划任务 + Node 启动器 |
| 服务端 `npm test` 实际跑 0 个用例 | 产物在 `dist-test` 而脚本找 `dist/test`；已改脚本 |
| 直接改数据库撤销绑定 vs 走协议 | 走 `desktop.revoke` 协议会**顶掉正在运行的桌面端连接**（手机短暂看到设备离线）；批量清理用「在线备份 + 事务更新 `revoked_at`」更稳 |

---

## 8. 工具脚本速查

| 脚本 | 用途 |
| --- | --- |
| `tools/probe/smtc-probe.ps1` | 读当前 SMTC 会话与元数据 |
| `tools/probe/volume-read.ps1` | 读系统主音量与静音状态 |
| `tools/probe/focus-window.ps1` | 把客户端窗口调到前台 |
| `tools/probe/click-client.ps1 -ButtonName "生成二维码"` | 点击客户端按钮 / 勾选框（UIA，支持 Toggle） |
| `tools/probe/read-client-text.ps1` | **读出界面所有文本**（含绑定码，比截图可靠） |
| `tools/probe/resize-window.ps1` | 调整窗口尺寸 |
| `tools/probe/screenshot.ps1 -Out <路径>` | 全屏截图 |
| `tools/shot-pwa.mjs <url> <输出目录>` | PWA 多视口截图 + DOM 核对 |
| `scripts/autostart/register-tasks.ps1 [-Remove]` | 注册 / 卸载开机自启计划任务（需管理员） |
| `scripts/autostart/install-node.ps1` | 下载 + 校验 + 解压固定版本 Node |
| `scripts/autostart/run-server.mjs` / `run-tunnel.mjs` | 守护启动器（选 Node、拉起子进程、退避重启、写日志） |

客户端诊断日志：`%TEMP%\nmrc-logs\desktop.log`（状态上报、指令执行、封面上传）。
服务端与隧道日志：`logs/server.log`、`logs/tunnel.log`。

---

## 9. 提交与推送

```bash
git add -A
git commit -F <消息文件>     # 消息用文件传，避免 shell 转义问题
GIT_SSH_COMMAND="ssh -o BatchMode=yes" git push
```

远程：`git@github.com:MTuoeAry/Network-Music-Remote-Control.git`（私有，SSH over 443）。
提交信息用中文，说明「改了什么 + 为什么 + 怎么验证」。

---

## 10. 文档导航

| 文档 | 内容 |
| --- | --- |
| `doc/跨网络电脑音乐遥控器——完整产品开发需求.md` | **需求与验收标准**（最高优先级） |
| `doc/项目开发与工程管理要求.md` | 工程规范、Git 与文档要求 |
| `doc/项目补充要求.md` | 补充约束 |
| `doc/ROADMAP.md` | 当前阶段、下一项任务、人工配合清单 |
| `doc/TESTING.md` | **全部实测记录**（第 0 阶段探测 + 第 1 阶段端到端、稳定性、运维） |
| `doc/PROGRESS.md` | 进度快照：功能矩阵、实测数据、验收差距、阻塞项（交接优先看这个） |
| `doc/ARCHITECTURE.md` | 架构、数据模型、关键流程、一致性规则 |
| `doc/API.md` | HTTP 接口、WebSocket 协议、错误码、校验规则 |
| `doc/DEVELOPMENT.md` | 环境、命令、调试、扩展播放器、改协议清单 |
| `doc/DEPLOYMENT.md` | 生产部署（域名/备案/反代/systemd/备份/验收） |
| `doc/DESIGN.md` | 视觉与交互规范（配色、排版、状态、动效、禁止事项） |
| `AGENTS.md` | Agent 接手指南与权限边界 |

---

## 11. 故障排查速查

| 现象 | 排查 |
| --- | --- |
| **手机打不开 / 只看到 1033 或空白页** | 先看客户端「服务状态」页的**手机入口**：显示「不可达」就是电脑侧网络或隧道问题，与手机、二维码无关。看 `logs/tunnel.log` 是否有「系统 DNS 暂不可用」或「隧道 90 秒没有边缘连接」；Wi-Fi 受限时等系统恢复即可，隧道会在 1 分钟内自动连上 |
| 手机入口显示「**电脑 DNS 解析失败**」 | 网卡可能写死了会拒绝查询的 DNS（真实案例：DHCP 上网但 WLAN 静态配置 202.202.208.111，对目标域名返回 `Query refused`，浏览器用 DoH 所以「看起来网没问题」）。`netsh interface ip show config name="WLAN"` 看「静态配置的 DNS 服务器」，改成自动获取或 223.5.5.5 |
| 手机入口显示「**隧道未连上**」且日志刷 7844 超时 | 到 Cloudflare 边缘的直连被运营商/网络阻断（实测 198.41.192/200/218 的 7844 TCP/UDP 均失败，而 443 与国内站点正常）。cloudflared 不支持出站代理，只能等链路恢复或换网络；看门狗会持续重试，恢复后自动连上 |
| 公网返回 **502** | 隧道在但后端没跑：看 `logs/server.log`、任务 `NMRC-Server` 状态、8787 是否监听 |
| 公网返回 **1033** | 隧道没有活跃连接：看 `logs/tunnel.log`；确认用了 `--protocol http2` |
| 域名连不上 / 超时 | 隧道没跑（任务 `NMRC-Tunnel`），或 Cloudflare 侧异常 |
| 手机打开要求重新绑定 | iOS 存储被回收时 Cookie 备份应自动恢复；若仍要绑，检查 `/api/binding/persist` 是否生效、Cookie 是否被清 |
| 手机显示「设备离线」 | 桌面客户端没连上后端：看 `%TEMP%\nmrc-logs\desktop.log` |
| 后端启动报 ABI 不匹配 | 用了 Node 24：改用 `H:\tools\node22`（或设 `NMRC_NODE`） |
| 启动器报「端口已在监听」 | 已有实例在跑，启动器会**正常退出**（不是故障） |
| 客户端界面列表不刷新 | 切到「设备管理」页会触发 `RefreshBindings()` |

---

## 12. 接手第一步建议

1. 读 `doc/PROGRESS.md` 确认当前状态与待办（比本文更新更细）。
2. 确认运维面正常：两个计划任务 `Running`、`https://music.orangestar.asia/api/health` 200。
3. 按 3.5 跑一遍同机验证，确认开发环境可用。
4. 优先做 **6.1 的第 1、2 项**：真机复验凭证恢复与连接提速观感（需要所有者配合扫码）。
5. 需要真机配合时，在 `doc/ROADMAP.md` 的人工配合清单中列出。

**开发纪律**

- 不做乐观更新，不造假数据。
- 播放器不支持的能力走能力检测降级，不写专用绕过。
- 调试期间系统音量不超过 2。
- 系统级改动（服务、计划任务、安装软件）先征得所有者同意。
- 重要改动同步更新 `doc/TESTING.md` 与 `doc/ROADMAP.md`。
- 验收以真实运行结果为准，记录环境、步骤、结果、证据位置。
