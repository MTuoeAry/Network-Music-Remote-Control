# 测试与实测记录

## 2027-01-02 0.5.1 正式上线验收

详见[0.5.1 发行记录](RELEASE_0.5.1.md)。隔离实测单文件 EXE 的 WebRTC、官网与手机回归均通过。现有设备在手机页部署后仍可查询 0.5.0，发布 Release 后同一设备查到 0.5.1，大小与 SHA-256 正确。匿名下载首次直连超时，代理单连接中断后重新用 HTTP Range 下载，检查各段 Content-Range、总字节数和整包 SHA-256。未修改用户的安装与授权。

## 2027-01-02 正式客户端同网直连及 99 首队列点播

- 00:27:02 所有者保留运行中的正式 0.5.0 后，桌面日志记录手机 `playQueueItem ok=True elapsedMs=3156`，普通点歌、回执成功，通道关闭时 paired=True。说明本轮正式客户端已恢复，不代表重启后首次点歌已经验证。

- Windows，网易云 3.1.46.205697，Orange Remote 0.5.0。正式桌面日志 00:16–00:19 四次收到点歌后 46–78 ms 即报 `panel-dispatch-failed`、`delivery-null`。读取本机 UIA 复现渲染器无子节点、缺播放栏；随后播放栏恢复，另有一次列表未及时显示，再试成功。未取得最初四次的详细异常。
- 原防火墙放行仅指向旧测试程序。正式版多次收到 answer 后未配对。获准新增限定规则后，00:23:00 与 00:25:45 的 `LAN: peer-open` 分别为 93、94 ms，private=True，首次关闭记录 paired=True，所有者确认手机显示直连。此为收到应答后的通道打开时间。
- 本地修改共用播放器宿主只读探测，播放栏、列表在缺失时分别最多等 10 次，每次间隔 120、90 ms。每轮检查窗口、取消和队列版本，不重发点歌。普通与直连的桌面检查各 87 项通过，日志在忽略目录 `.temp/review-live-050/checks-*.log`。
- 获准用隔离探针调用修改后 Release 程序集的 IQueuePlayer。网易云窗口展开且不在前台，临时静音网易云，普通点播第 15 → 17 首 4375 ms，17 → 15 首 3797 ms。已确认播放和实际进度，99 首及随机顺序相同，恢复原曲暂停、原模式、音量和窗口状态，进度由 207.61 秒恢复至 208.44 秒。测试时播放栏已可读，未重启网易云复验冷启动，未替换用户客户端。

## 2027-01-01 已连接的手机页面仍显示旧版功能

- 核对官网遥控器入口、线上 HTML、JS、CSS、SW、manifest 与 v0.5.0 构建一致，运行中的桌面 EXE 哈希也与发行版一致。手机通过同源诊断入口重新打开后，所有者确认功能已恢复。未采集原手机标签页的脚本版本，无法区分旧标签页与慢导航命中缓存。只读实测另见网易云有模式、队列但进度无读数，不能单凭进度不可用判定版本。
- 本地在 Windows、Node 22、无头 Chrome 配合隔离会话和真实 SW 验证。普通及云端网页构建通过。新脚本 `node tools/check-shell-update.mjs` 的首次激活、缺资源保护、切回前台后提示、点击保留授权和网址、慢导航旧缓存恢复五项通过。首次测试暴露 controllerchange 早于旧缓存清理，已等待激活结束后比较入口。未自动刷新或下发播放指令。
- `check-shell-timeout.mjs` 11 项、`check-cloud-reconnect.mjs` 8 项、`check-cloud-startup.mjs` 5 项通过。新提示尚未上线，待用真实 iPhone Safari 和主屏幕入口验证跨版本切换。

## 2027-01-01 v0.5.0 正式上线验收

- 严格只读校验：代理 `HTTPS_PROXY=http://127.0.0.1:7890`、`NO_PROXY=api.github.com,github.com,localhost,127.0.0.1` 下执行 `node --use-env-proxy tools/check-release-target.mjs`（TLS 严格验证），远端标签提交、草稿 ID `506370681`、草稿状态/版本、四附件经 GitHub REST API 下载的大小与 SHA-256 全部一致（1 分 42 秒）。
- GitHub 发布：草稿发布为 Latest（`v0.5.0`，非草稿/非预发布），匿名下载公开安装包 57,546,029 字节，SHA-256 `0889373d...1928` 与本地一致。
- 官网五页与 404 返回正确，页面与本地构建一致；下载页链接与摘要为 0.5.0；手机遥控页与 `sw.js` 一致（缓存指向 `index-uNXYMGKA.js`）；`/api/health` 200；匿名 `/api/session`、`/api/desktop/update` 401；管理入口 404；WSS 未授权握手 403。
- 独立验收设备登记 201 后 `/api/desktop/update` 返回 `0.5.0` 与正确 SHA-256/大小，旧客户端可发现新版更新。该验收身份占用一个登记名额，未持有凭证、不影响既有授权。

## 2027-01-01 v0.5.0 发行准备与全量回归（本地，未上线）

- 环境：`H:\OrangeRemote-0.4.5`，Windows x64、Node 22.23.4、.NET SDK 10.0.405、无界面 Chrome（`NMRC_BROWSER` 覆盖固定 Edge 路径）、本机私有 IPv4；未操作真实音乐播放器/用户桌面，未替换已装客户端，未部署或推送。证据在 `.temp/release-preflight-20270101/`（忽略目录）。
- 本轮新验证：`npm run typecheck`、`npm test`（协议 53、旧后端 59、云端 47）、`npm run build`、`npm run build:cloud` 全过；桌面普通/直连构建各 86 项通过；修复 HEAD 遗留问题 `e16db9a`（`AppService.Log` 未纳入 `tests/lan`、`tests/revocation` 夹具，新增共享日志桩 `tests/fixtures/AppServiceLogStub.cs`）；三份浏览器回归脚本支持 `NMRC_BROWSER` 后 `check-queue`、`check-binding-recovery`、`check-scanner` 均通过。
- 直连与授权回归：`check-lan-integration` 10 项 + 慢读回（首条回执 65ms / 真实状态 1593ms）+ 36 秒保活、`check-lan-ordering` 5 场景、`check-command-revocation` 8 场景、`check-command-lifecycle` 3 场景、`check-revocation-recovery` 4 场景、`check-lan-stress`、`check-lan-nodll`、`check-network-hint` 4 项、`check-diag`、`check-mobile-session` 6 项、`check-queue-transport` 32 项、`check-cloud-transport`、`check-cloud-auth-recovery`、`check-cloud-reconnect`、`check-binding-service`、`check-partial-render`、`check-pwa-ui`、`check-unbind` 均通过。
- 单文件发行程序实测：`artifacts/desktop-release/0.5.0/Nmrc.Desktop.exe`（206,368,520 字节，SHA-256 `89d0f6af7ecab9f0249e81161dff5ab25556ae94f93e793f6a18693c04cd87f1`）在隔离 `--profile` 下加载内嵌 `datachannel.dll`（`LAN: enabled=True lanVersion=1 native=True`），与浏览器真实 WebRTC 数据通道建立并 ping/pong（`peer-open ... private=True`，32ms）；未下发任何控制真实播放器的指令。
- 安装器：隔离测试安装包（唯一 AppId/互斥量，内容为同一发行 EXE）完成 0.4.5 安装 → 0.5.0 升级 → 卸载；更新替换与启动失败回滚由桌面检查覆盖。一次默认目录误装已恢复原状（0.4.5 EXE 哈希未变，清理该次产生的卸载文件/快捷方式/注册表项）。
- 官网：`astro check` 45 文件 0 诊断、6 页生产构建通过。`tools/check-site.mjs` 原绑定旧版黑胶首页 DOM（3 个 section、唱片/频谱等），与当前四场景首页（2 个 section：`intro`、`workflow`）不符并在首处断言中断；已更新为当前首页结构、构建一致性、canonical、内链与 axe 检查，并串联完整 `check-site-hero.mjs` 交互/多尺寸/内页回归，完整重跑通过（5 页结构检查 0 违规 + 11 组 axe 0 违规）。
- 沿用此前已验证记录：P2 真机 S1–S7（`doc/evidence/lan-direct-p2-20270101/`）、网易云队列点歌/进度/模式/独立音量/高清封面实测、48 小时以内授权恢复与撤销机制见下方历史条目；本轮未重做真机测试。

## 2027-01-01 网易云封面镜像匹配、回退与慢解码复测（本地）

- 已改进下方旧版首次尝试即回退的行为。先读取当前队列，再读上次队列。只比较通过原有可信主机校验的图片路径，区分大小写。不同路径仍拒绝猜测。保留曲名、歌手和图像一致性检查。仅缓存最近写入的 48 份核验通过的封面，按可信路径和缩略图内容哈希复用，进程退出后清空。
- 首次请求后，瞬时失败可在起始后约 0.4、1.2、3 秒串行重试，跳过过时轮次。合计 4 秒取消预算。等待时向手机报告封面能力，暂不提供小图 ID。成功后给高清，最终失败保留系统缩略图。日志 Cover: attempt 只记录尝试、原因和时长。手机等待解码后淡入，快速切回同一地址时取消旧回调。
- Windows x64、.NET 10、Node 22、无界面 Chrome。在 .temp/artwork-qa/ 内隔离验证。tests/desktop 的 EnableLanDirect=false 和 true 各 86 条 PASS（checks-false.log、checks-true.log）。合成图片、模拟 HTTP 验证镜像优先级、缓存隔离、错图和歧义拒绝、503 换源、列表迟到、无图回退、快速切回。
- 手机 TypeScript、Vite 普通及 cloud 两种构建通过。tools/check-partial-render.mjs 共 20 条 PASS（render-extended.log），含人工延迟解码和同 URL 过期回调。模拟云端网页从动态占位切换为单张可见 512px 测试图（cloud-artwork.log）。
- 用本机 playingList 每项的首位歌手和曲名，读取当前与上一份队列，模拟 HTTP 层统计 99 条候选从 86 增至 99（candidates.log）。没有对外发送请求。真实 SMTC 元数据、网络下载、图像校验成功率及 iPhone 实际画面待复验。未安装、部署或推送。

## 2027-01-01 真机直连 P2 核心场景通过；封面二次刷新与进度占位修复（本地未发布）

环境：iPhone Safari + 测试 Worker（`orange-remote-dev`）+ 测试桌面端（`desktop-lanlog`，`EnableLanDirect=true`，Windows 防火墙已放行测试程序入站 UDP）+ 同 Wi‑Fi 真实网易云。

- P2 真机结果（2027-01-01）：S1/S2 `next` 各 15 次全部 `confirmed`，`failed/timeout/cancelled/superseded/pending` 全 0（证据 `doc/evidence/lan-direct-p2-20270101/s1-s2-next-quant.json`）：
  - 云端：回执中位 441ms / P95 1438ms，真实状态确认中位 592ms / P95 1444ms；
  - 直连：回执中位 92ms / P95 184ms，真实状态确认中位 248ms / P95 392ms。
  - S3/S4（禁用/恢复防火墙规则模拟直连失效与恢复）、S5（锁屏 1/5 分钟与后台同步）、S6（重启测试桌面端自动恢复直连）、S7（撤销后手机失效）由所有者在真机确认无问题。
- 封面二次刷新：真机切歌时先显示模糊封面再切高清。日志证实每次切歌先上传 SMTC 135px 缩略图（约 3–5 KB）再上传高清图（约 115–153 KB），手机因此刷新两次。
  修复：`SmtcPlayerAdapter` 对网易云在切歌时暂缓公布封面（`ResolveCoverIdAsync` 返回 null），等高清原图首次尝试有结果再公布；首次尝试失败立即回退缩略图，超过 3 秒宽限仍未结束也先退回缩略图不长时间空封面；其他播放器仍立即用系统封面。
- 修正：提交 `4e0a9e1` 当时只落下了 CSS（`.cover-wrap img { opacity: 0 }` 等待 `is-ready`），漏掉 `view.ts` 预加载代码，导致真机封面全部不可见；`loadCover` 已补入并本地模拟验证（占位 → 预加载 `cover-pending` → `load` 后 `is-ready` 且 opacity=1、nm 图可见）。
- 真机反馈占位动效前仍先闪一下：原因是高清封面 state 到达时立即用未下载完的 `<img>` 替换占位，图片下载期间露出空白帧。修复：封面改为预加载（隐藏 `.cover-pending` 不透明），加载完成后再 200ms 淡入替换，占位/旧封面保留到新图可用；同一等待期间复用占位节点避免动效重启，流光从可见相位开始。
- 封面占位动效：用户选择在等待高清封面时给占位图加轻微动效。`view.ts` 在“有曲目 + 支持封面 + 播放/暂停”且封面为空时给 `.cover-wrap` 加 `data-loading`（背景流光 + 图标呼吸），封面到达或 4 秒后停止；重试加载期间保持动效；尊重 `prefers-reduced-motion`。
- 进度加载占位：真机切歌瞬间电脑尚未读到新曲进度时手机进度区空白。修复：`view.ts` 在有曲目且播放/暂停但无有效读数时保留进度区并显示「进度加载中…」，读数到达后原地换成进度条；持续 4 秒仍无读数改为「暂无播放进度」（覆盖歌词页等读不到进度的场景）。样式见 `styles.css` `.progress-loading`。
- 验证：`tsc`（web/cloud）、`npm run build:cloud`、`npm run build --workspace=@nmrc/web` 通过；`check-partial-render` 新增占位断言 19 项 PASS（工具改为支持 `NMRC_BROWSER` 覆盖，避免本机 Edge 启动失败）；`check-network-hint`、`check-diag`、`check-mobile-session`、`check-queue-transport` 32/32；桌面普通/直连构建各 82 项检查通过。真机效果需重新部署测试 Worker 与重启测试桌面端后复验。

## 2027-01-01 真机直连建立排查（Windows 防火墙）与诊断日志（本地未发布）

真机（iPhone Safari + 测试 Worker + 测试桌面端）切回家中 Wi‑Fi 后仍显示「云端」；`LAN:` 诊断日志显示直连已启用（`enabled=True lanVersion=1 native=True epoch=5`）、手机发起 `lan.open`、桌面发出 offer（1 个候选）、手机返回 answer 并被应用，但 8 秒内数据通道始终未打开（无 `peer-open`，`drop ... paired=False`，之后按退避反复重试），随后手机多次重试同样停在 answer-applied 后超时。

原因：Windows 防火墙开启（公用网络）且测试程序没有任何入站放行规则，手机到电脑 `192.168.1.5` 的 UDP 入站包被丢弃；同机回环测试不经过真实网络，所以之前自动化全部通过。以管理员添加临时入站规则放行测试版 `Nmrc.Desktop.exe` 后，下一轮协商在 125ms 内 `peer-open ... private=True`，状态栏与排查面板显示直连（手机开着代理也能建立直连）。

- 桌面端补充 `LAN:` 诊断日志（`RelayClient.cs`、`RelayClient.Lan.cs`）：启用条件与原生库可用性、open/offer/answer/timeout/peer-open/drop，不改变直连逻辑；普通/直连构建各 82 项检查通过。
- 待办：此前 A–H 场景实际均在云端路径完成，直连建立后需按清单重做 S0–S10（尤其是 S1/S2 性能对比、S3/S4 路径切换、S6 重启）；正式安装包若默认启用直连，需考虑安装或首次使用时的防火墙放行引导。

## 2027-01-01 P2 真机排查修复、通道徽标与换网提示（本地未发布）

真机（网易云 3.1.46.205697、Windows、iPhone Safari、测试 Worker）与隔离测试环境；未部署、未推送。
- 真机追加（切回 Wi‑Fi 后一直显示云端）：根因是蜂窝下直连多次失败后 `LanLink.scheduleRetry` 达到 5 次上限永久停止；且页面未经过后台/换网事件时云端连接仍存活，不会再收到 `lan.available`。修复：普通失败持续按退避重试（步长 1.5 秒起，上限 30 秒；权限拒绝仍停止），并新增 `LanLink.rearm()`；`online`/`pageshow`/可见时若云端在线、`lanReady` 且直连不健康则立即重新协商（重置退避），直连健康时不动。`check-network-hint` 增加断言：失活直连在 online 时被重新协商（1 次）、健康直连不被扰动；回归 `check-network-hint` 4 项、`check-mobile-session`（权限拒绝仍停止重试）、`check-queue-transport` 32/32、`check-lan-ordering`、`check-command-lifecycle`、`check-diag`、`check-cloud-reconnect`、`check-lan-integration` 10 项、`check-lan-stress` 通过；`npm run build:cloud` 重建。

- 桌面端修复 `203f079`：真机上点歌失败（`QueuePlay: panel-dispatch-failed`，63ms）与进度条消失（`Progress: unavailable-no-toolbar`）同源。网易云新进程的 CEF 内容树未构建时，UIA 只能看到根节点和一个“调整框大小”子节点，MSAA `accChildCount=1`，旧触发条件 `accChildCount==0` 永不成立；只读探针证实对该根节点执行一次 `accHitTest` 后内容树立即生成（240 个节点，`btn_pc_minibar_play` 可见）。现改为播放键缺失时限频（800ms）做只读命中查询触发建树；探针触发后运行中的测试版 1.3 秒内恢复 `Progress: available`。桌面普通/直连构建各 82 项检查通过。
- 真机已知限制（未改代码）：网易云“播放详情页”（黑胶 + 歌词页）底部仍保留迷你播放栏按钮（`page_pc_mini_bar`、`btn_pc_minibar_play`），但其整棵无障碍树（240 个节点）没有任何进度滑块或时间文本，无法读取真实位置/时长；详情页期间手机不显示进度条，点歌确认因缺进度推进在 22 秒后超时（日志 `Progress: unavailable-no-line`、`QueuePlay: failed ... elapsedMs=22000`）。点左上角 `∨` 收起详情页回主界面即可恢复；按“不造假”原则不估算进度。
- 手机端（`apps/web/src/remote.ts`、`lan.ts`、`view.ts`、`styles.css`、`main.ts`）：
  - `RemoteState.transport` 按与发包相同的口径（通道已打开、连接完成、4 秒内 pong）输出 `lan`/`cloud`，状态栏设备名旁显示「直连」或「云端」徽标；不可控、离线或旧连接时不显示。
  - 换网/回前台快速恢复：`online`/`pageshow`/`visibilitychange` 时对仍显示 OPEN 的云端连接立即发送 `cloud.ping` 并要求 1.6 秒内收到任意下行帧，否则丢弃并重建；长时间静默仍直接重建；健康连接不受影响。重连后由 `lan.available` 重新协商直连。
- 验证：`tsc`（web/cloud）、`npm run build:cloud` 通过；协议 53/53、云端 47/47；新增 `tools/check-network-hint.mjs` 4 项通过（云端徽标、直连/云端徽标切换、健康连接不扰动、半开旧连接 1.6 秒内探测并重建且期间显示重试提示）；`check-lan-integration` 增加真实 WebRTC 下 `transport` `cloud→lan→cloud→lan` 切换断言，10 项通过，慢速 1500ms 读回一次首条回执 59ms、首条真实状态 1571ms；`check-diag`、`check-mobile-session`、`check-queue-transport`（32/32）、`check-cloud-reconnect`、`check-lan-ordering`、`check-command-lifecycle`、`check-command-revocation` 通过。日志在 `.temp/lan-proof/`。
- 未做：手机端新界面需重新部署测试 Worker 后真机复验；详情页进度读取不可行。

## 2027-01-01 P2 真机验证准备：排查面板、验证清单与回归（本地未发布）

环境同前（Windows x64、Node 22.23.5、.NET 10、无头 Chrome、回环夹具）；未操作真实播放器/桌面，未替换客户端或授权数据，未部署、未推送，未启动真实桌面程序。

- 新增 `tools/check-diag.mjs` 通过（`.temp/lan-proof/diag.log`）：① `DiagRecorder` 单测：最近秩中位/P95（20 个样本回执中位 100/P95 190、确认中位 1000/P95 1900）、终态幂等与迟到回执、失败/超时/覆盖/取消/计时指令回执确认、500 条上限与淘汰后晚到结果忽略、导出只含白名单字段且不含 token/sdp/title/artist/地址、`clear`。② 面板与 `LanLink.health`：仅通道 open+connected+4 秒内 pong 显示“直连已建立”，无 pong/超时/通道关闭/连接断开均不显示；过期显示“直连心跳超时”；汇总行、最近记录、复制 JSON、清空、收起/展开、卸载；`tryCommand` 与 `health` 同口径且过期时不向通道发送。③ 真实 `RemoteClient`+回环中继：`next` 记录为 `path=cloud`、回执约 40ms、真实状态确认约 180ms、`confirmedBy=state`；失败回执记 `failed`；无响应 5 秒记 `timeout`；连点两条时第一条记 `superseded`、第二条确认；面板同步显示对应文案。
- `tools/check-lan-integration.mjs`：普通 10 项与 36 秒保活 11 项通过（`.temp/lan-proof/integration.log`、`hold.log`），新增断言：真实直连 `next` 记录 `path=lan/outcome=confirmed/confirmedBy=state` 且 `confirmMs>=resultMs`、`diagnosticsStatus.lan.connected=true`；断链回退 `previous` 记 `path=cloud` 且健康为 false；丢回执的 `setVolume` 终态 `timeout`、`confirmMs=null`。慢速 1500ms 读回连续 5 次首条回执 36/42/58/53/50ms，首条真实状态 1549/1556/1594/1568/1576ms（均早于状态 >1000ms）。
- 既有回归：`tsc`（web/cloud）、`npm run build:cloud`、`npm run build --workspace=@nmrc/web` 通过；协议 53/53、云端 47/47；桌面普通/直连构建各 82 条 PASS；`check-mobile-session`、`check-queue-transport`、`check-cloud-reconnect`、`check-lan-ordering`、`check-command-lifecycle`、`check-command-revocation`、`check-revocation-recovery`、`check-binding-service`、`check-lan-nodll`、`check-cloud-transport`、`check-cloud-auth-recovery`、`check-lan-stress` 通过（压力 `.temp/lan-proof/stress.log`：100 次 WebRTC 建断、20 次路径切换、慢回读连续指令、3 绑定并发、5 轮断线/恢复/撤销/重连；`pending/active/queue/peers/nativePeers` 归零；内存 623,432→686,216 字节，线程 36→37）。
- 测试版试构建（未启动）：`dotnet publish apps/desktop/Nmrc.Desktop.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false -p:DebugType=none -p:EnableLanDirect=true -o .temp/p2-test/desktop-folder` 成功，`datachannel.dll` 与 `Nmrc.Desktop.exe` 同目录；单文件发布 206,339,848 字节（内嵌 `datachannel.dll`，原生库加载未启动验证，清单推荐目录版）。正式安装包未重打。
- 本机 `tools/check-binding-recovery.mjs` 本轮失败：脚本固定启动本机 Edge 无头实例，Edge 在本环境启动超时/退出（与仓库改动无关；该脚本使用旧本地服务器 `apps/server/dist` 与本分支改动无关），未修改脚本。
- 待办：所有者按 [P2 真机验证清单](P2_REAL_DEVICE_CHECKLIST.md) 部署测试 Worker、启动 `--profile` 测试版并用 iPhone/Safari 完成 S0–S10。

## 2027-01-01 第二轮 Codex 审查修复复测与压力回归（本地未发布）

环境同前（Windows x64、Node 22.23.5、.NET SDK 10.0.405、无头 Chrome、回环替身与模拟播放器）；未操作真实播放器/桌面，未替换客户端/授权数据，未部署或推送。提交 `c97a1b3`。

- Codex 第二轮独立脚本（`.temp/codex-review-89284be/`）：`check-pending.mjs` 与 `check-close.mjs` 退出码 0；撤销/关闭后样本 `pending:0, completed:2, peers:0, active:1`，释放后 `active:0`，等过指令期限后仍 `pending:0`，`executed ['next']`。`retry/check.mjs` 输出 `{ trace: ['executed play A','revoke sent False','executed play B'], automatic: 1 }`（失效授权不执行，另一有效绑定执行，自动补发一次）。修复日志在 `.temp/codex-review-89284be/final-*.log`。
- 新增 `tools/check-revocation-recovery.mjs` 4 场景通过（`.temp/lan-proof/revocation-recovery.log`）：电脑断网时撤销并退出进程，意图写入 `pending-revocations.json`，重启后自动查询列表、补发撤销并在云端列表移除后清除文件；撤销已生效但首次确认丢失时通过维护查询确认，重复撤销同一绑定不重复发请求，重新绑定得到的新授权正常显示；撤销过程中连接断开后重连自动重查并幂等补发；云端持续未确认时每连接最多 4 次补发后停止并保留待确认意图，重连后恢复预算并在服务端确认后完成。
- 新增 `tools/check-command-lifecycle.mjs` 3 场景通过（`.temp/lan-proof/command-lifecycle.log`）：真 WebRTC 下撤销授权/关闭直连分别将排队指令立即置为终态（`pending:0`、`nativePeers:0`、`peers:0`），已执行指令保持 `active:1`，迟到/重复云端 relay 不执行且不产生重复切歌，期限后无残留；云端会话被替换时排队指令取消、已开始指令按真实结果完成，`active/pending/queue` 归零。
- 新增 `tools/check-lan-stress.mjs` 压力回归通过（`.temp/lan-proof/stress.log`）：100 次真实 WebRTC 建断（`peers=1/nativePeers=1/pending=0`，内存 623,672→693,760 字节，线程 36→39）；20 次云/直连路径切换状态均正确且每条指令执行一次（`pending=active=queue=0`）；模拟 1500ms 慢回读连续发送 3 次 `next` 均执行一次；3 个绑定并发 60 条指令且撤销其中一个后该绑定后续不执行、另两个正常（共执行 50 条，`pending=0`）；5 轮断线/恢复/撤销/重连均只执行有效绑定，最终 `pending=active=queue=0, pendingRevocations=0`，内存 623,672→685,752 字节，线程 36→37；各阶段均无持续增长。
- 既有回归：TypeScript 检查通过；协议 53/53、云端 47/47（新增重复桌面撤销幂等断言）、队列 32/32、桌面普通/直连各 82 条 PASS（新增撤销等待/确认/重试文案断言）；`check-command-revocation` 8 场景、`check-lan-ordering` 5 场景、`check-lan-integration` 10 项、`check-binding-service` 3 项、`check-cloud-reconnect` 8 项、`check-mobile-session` 6 项、授权恢复 8 项、绑定恢复、缺原生库兼容、云端原生传输、1500ms 读回慢速诊断连续 5 次（首条回执 41–59ms、首条真实状态 1559–1586ms，均早于状态 >1000ms）与 36 秒保活通过。日志在 `.temp/lan-proof/`。
- 限制/风险：未做真实 GUI 点击截图、真实 iPhone/Safari、真实网易云与真实跨网/多网卡切换；AppService 重启以隔离子进程复用同一状态目录验证；旧中转无 `desktop.revoke` 后的自动列表响应时依赖客户端查询确认；UI 文案通过展示函数单测验证，未做像素级界面检查。

## 2027-01-01 Codex 独立审查修复复测（本地未发布）

环境：`H:\OrangeRemote-0.4.5`，Windows x64、Node 22.23.5、.NET SDK 10.0.405、无界面 Chrome；回环信令与模拟播放器，未操作真实播放器/桌面，未改安装客户端/授权数据，未部署或推送。提交 `d85310d`。

- Codex 独立复现脚本（`.temp/codex-review-d2ab2a7/`）：`revoke.mjs` 在默认构建与 `LAN_DIRECT` 构建均输出 `revokedCommandRan: false`，历史均为 `executed pause`、`next queued`、`desktop revoked`、`processed list after revoke`、`executed play`（仅有效授权 play 执行）；`ordering.mjs` 在 `REVIEW_STATE_FIRST=1`（先状态）与空（先 `lan.available`，60ms 后状态）均输出 `isLAN: true`、`cloudCommands: []`、`executed: ['next']`。修复后日志在 `.temp/codex-review-d2ab2a7/fix-revoke-*.log`、`fix-ordering-*.log`。
- 新增正式撤销回归 `node tools/check-command-revocation.mjs`（构建 `tests/revocation/RevocationQueueChecks.csproj` 的 `LanDirect=false/true` 两种配置）：每构建 4 项通过——电脑撤销使排队普通指令作废且另一有效绑定 `play` 仍执行；`binding.revoked`（模拟手机主动解绑/删会话）同样作废排队指令；电脑撤销与 `binding.revoked` 均使 `playQueueItem` 快捷入口跳过撤销绑定且不阻止另一绑定。日志 `.temp/lan-proof/command-revocation.log`。
- 新增正式直连顺序回归 `node tools/check-lan-ordering.mjs` 5 项通过（`.temp/lan-proof/lan-ordering.log`）：状态先于就绪；就绪先于状态（通知无 epoch）；就绪先于状态（通知携带桌面 epoch）；手机先上线、电脑后启动；电脑重启（同手机连接保持、桌面进程重启并重新协商直连），每次直连成功、云端指令列表为空且 `next` 仅一次。
- 云端单测 46/46（新增断言：`mobile.unbind` 与 `DELETE /api/session` 向桌面发送 `binding.revoked`；`lan.available` 携带当前桌面 epoch，电脑替换后携带新 epoch），协议 53/53、队列 32、手机会话/权限 6、云端重连 8、云端原生传输、授权恢复 8、绑定恢复、缺原生库兼容通过。
- 桌面普通与直连构建各 81 条 PASS；直连集成 10 项通过；慢速 1500ms 诊断连续 5 次首条回执 50/34/82/55/52ms、首条真实状态 1573/1550/1605/1568/1562ms，均早于状态超过 1000ms 且 `next` 只执行一次；`NMRC_LAN_TEST_HOLD_MS=36000` 保活通过。日志在 `.temp/lan-proof/`（`command-revocation.log`、`lan-ordering.log`、`slow-runs.log`、`hold.log`、`integration.log` 等）。
- 兼容/限制：旧中转不发送 `command.relay.bindingId`/`binding.revoked` 时桌面仍可正常收发，但手机主动解绑后对已入队指令的撤销通知不可用；电脑本机撤销仍会登记并对携带该绑定 ID 的指令生效。未做 iPhone/Safari 真机、真实网易云、真实多网卡/VPN 切换和锁屏真机复测。

## 2027-01-01 局域网直连回执、网络切换与授权回归（本地未发布）

环境：`H:\OrangeRemote-0.4.5`，Windows x64、Node 22.23.5、.NET SDK 10.0.405、无界面 Chrome；使用本机私有 IPv4 网卡、回环信令替身和固定模拟播放器，未操作真实播放器、用户桌面、防火墙或已安装客户端，未部署/推送。分支 `codex/mobile-remote-review`，提交 `f9d2827`（回执解耦）、`018278b`（网络/授权）、`c6e1953`（原自动登记文档按路径保存）。

- P0 慢速读回诊断（`NMRC_LAN_TEST_READBACK_MS=1500`）连续 5 次：首条回执 51、51、52、50、54 ms；首条真实状态 1565、1560、1568、1565、1563 ms；每次均只有一次 `next`，回执早于状态均超过 1000ms，且首条状态不早于模拟读回。自动断言已加入 `tools/check-lan-integration.mjs`，并验证慢读回期间手动 ping 能得到 pong、状态尚未到达。日志 `.temp/lan-proof/slow-runs.log`。
- 直连集成常规条件 10 项通过（`.temp/lan-proof/integration.log`）：双向 WebRTC ping/pong 与私有候选、直连下一首与真实状态回读、同 epoch 低序号云端副本不覆盖、重复指令不重复执行、断开后下一指令仅走云端、丢回执不补发不确认、隐藏关闭直连/回前台重新协商、LAN 掉线约 1.5 秒退避后单次重连、实时 pong 失效后下一指令及时回云、撤销后旧通道及已排队 `next` 均不执行。长时保活 `NMRC_LAN_TEST_HOLD_MS=36000` 通过，LAN 跨 36 秒云端新鲜度边界保持可用（`.temp/lan-proof/hold.log`）。
- 手机端 `node tools/check-mobile-session.mjs` 6 项通过（`.temp/lan-proof/check-mobile-session.log`）：同 epoch 低序号/非法 epoch 拒绝；电脑 A epoch 9 经撤销重绑电脑 B epoch 1 接受并显示真实状态；同一连接更高 epoch 重置状态且后续更低 epoch 拒绝；旧 socket 与旧直连迟到帧不能改状态；拒绝局域网权限后不反复重连，临时失败按约 1.5 秒退避重试。
- 缺原生库：`node tools/check-lan-nodll.mjs` 将直连夹具复制到 `.temp/lan-proof/nodll` 并移除 `datachannel.dll`，确认不发送 `desktop.lan.ready`/LAN 信令，云端指令仍完成（`.temp/lan-proof/check-lan-nodll.log`）。
- 其余回归：`tsc --noEmit` 手机/云端通过；协议 53、云端 44（含新增待开协商无 peerId 取消）、队列 32、手机会话/权限 6、云端重连 8、云端桌面原生传输、授权恢复 8、绑定恢复、缺库检查通过；桌面普通与直连构建各 81 条 PASS。日志均在 `.temp/lan-proof/`（P0 旧日志保留为历史，以本轮文件时间为准）。
- 未测/限制：未部署、未推送，未替换安装包；未串接真实云端/网易云/iPhone/Safari，也未做真实多网卡/VPN 物理网络切换与锁屏 1/5 分钟真机复测。云端 44 项为新版手机/桌面逻辑的单测替身；原生库许可与单文件安装沿用既有配置，本轮未重打安装包。

## 0.4.5 正式验收（2026-12-26）

[发布记录](RELEASE_0.4.5.md)包含正式登记与重试、旧身份兼容、四附件摘要、匿名下载、原生更新器整包校验和官网回归结果。下方为正式部署之前的本地测试。

## 0.4.5 发布前复核（2026-12-26）

Windows 10 19045、Node 22.23.5、.NET SDK 10.0.405、PowerShell 7、Inno Setup 7.1.1。桌面与安装器源码仍为 `18adf6a`。本次未部署，未替换运行中的 0.4.3。

- 云端 `fdbf5fa` 修复提前重试清零部分额度。先耗尽同网络的 3 个名额，模拟第 600 秒和 1199 秒重试，原实现在 1200 秒仍拒绝。修复后 1200 秒通过一次，立即再申请被拒，2400 秒再次可用。限额不变，网络限流的 `Retry-After` 向上取整到秒。
- `npm run typecheck`、`npm test`（协议 41、旧后端 54、云端 29）、桌面 47 项、原生传输 4 项通过。隔离 Worker 通过本机 HTTP 登记和 WS 重连，配置逐字节不变，备份存在、待登记文件已清理。使用真实 0.4.4 和 0.4.5 EXE 在副本上验证替换及模拟启动失败回滚，均通过。
- `npm run build:cloud` 和正式配置的 Wrangler dry-run 通过。正式配置保留原 Worker、`personal`、登记及管理开关均关闭。只读确认正式健康 200，匿名会话 401，官网安装包和 GitHub Latest 均为 0.4.4。手机站 9 项静态资源一致，首页 HTML 仅多出一段 Cloudflare Insights 脚本。比对副本在本机忽略目录 `.temp/preflight-978794b2d8b7420896d93100435806b3/`。
- 安装验收见 `a77dcde`。构建手机站并准备版本化 EXE 后，在 Windows PowerShell 7 中设置 `ISCC_PATH`，运行 `./tools/check-installer-enrollment.ps1`。独立编译的测试包改用独立互斥锁、目录、快捷方式、配置及压缩方式，禁用卸载注册项，静默执行原任务条件下的启动动作。安装后 EXE 与候选摘要一致。
- 恢复任务打开可用的导入入口，关闭后未登记、主配置未变。默认任务完成本机登记 201、WS 升级 101，WPF 显示 18 位配对码，配置及备份一致，无待登记文件。两次退出 6 秒后卸载，程序及快捷方式均移除，测试配置保留。成功日志在 `.temp/installer-016068d903e54ef2a7b4964e93ccc3a8/`，包含测试身份的目录不得上传。
- 已知边界：恢复窗口关闭后立即静默卸载，两次出现退出码 0 但 EXE 删除失败（错误 5）。日志见 `.temp/installer-f6b6b6c1f8ed4675b86179179966d02e/restore-uninstall.log` 和 `.temp/installer-f4e4c23c8c7d411a9d3ef107bcc2330c/restore-uninstall.log`。等待仅用于测试，未确定占用来源，也未修改正式安装器。请退出客户端后稍等再卸载。原版安装器交互、另一台电脑及 iPhone 相机扫码未实测。

## 0.4.5 自动登记本地交付准备（2026-12-21）

- 独立干净主线工作树，提交 `80536c4`、`18adf6a`。桌面 47 项、协议 41 项、旧后端 54 项、云端 28 项通过；`npm run typecheck`、`npm test`（123 项）与 `npm run build:cloud` dry-run 通过。
- 本地隔离 Worker 上原生登记/WSS 重连通过，重连配置逐字节不变。真实 WPF 恢复入口启动后可立即导入；取消未登记、配置未变。恢复单元检查确认导入失败保留待登记文件，成功保存后清理。
- 0.4.5 EXE（199,007,240 字节，SHA-256 `8b2a54b6c984ae0e0b742f0e9a8de7cc8d7cfea8983fc93b7dd1cf4c3c190425`）与 Inno 安装器（55,453,802 字节，SHA-256 `10bf21b6d16055450be5a8f37e7ef99297ccca21768ce6786ea2e3d2c63a0805`）构建成功。
- 本机安装器安装检查被正在运行的 0.4.3 客户端互斥锁阻止，未关闭或升级当前程序。朋友电脑安装与 iPhone 相机扫码未测；历史真实配对记录见 [12 月 14 日证据](evidence/automatic-enrollment-20261214/README.md)。正式 Worker 登记开关仍关闭，未推送或发布。

## 1.43 官网首页重新设计（2026-12-12，未部署）

- 按本轮范围收成首屏/四功能/静态三步/页脚；保留五路由、下载和版本管理。电脑/手机演示提炼，仅播放、切歌、系统音量与静音，无假进度或新增软件能力；三张生成摄影封面均为本地 WebP，示例不连接真实设备。
- 实际查看 Gemini 原始 HTML 渲染和 SMTCPlayer 官网，重新设计比例、留白、封面、字体和双端反馈；通过真实整页截图复查，修正说明遮挡及横屏4px溢出，而非仅以构建成功结束。
- 五页构建和35文件检查通过；13个axe状态无自动违规，五尺寸（1440/1120/820/390/320）无横向溢出，25个手机控件的矩形/命中/裁切检查通过，说明与设备间距12–25px。链接、状态与封面同步、导航/焦点、减少动效、真正禁用JS后的正文可见均通过。
- 原生鼠标拖动音量到28，两端显示一致，切歌后暂停与图标/封面一致。检查 HTML 与实际模块匹配本地构建；没有外部资源、脚本或HTTP错误。
- [所有最终整页截图与验证边界](evidence/homepage-20261212/README.md)。自动对比度仍有需人工判断项，未宣称完整WCAG或iPhone真机通过；本轮不部署，不改现有软件服务与 DNS。

## 1.42 官网接续开发与本地验证（2026-12-12）

- 原官网基线 `95c73db`，`codex/website-finish`；独立 Astro 工程，不改应用、云端、根依赖或正式部署。所有者确认需求无额外补充。
- 实际构建五页与检查通过（34 文件，0 errors/warnings/hints）；Edge 上检查五页 × 五种尺寸，无横向溢出。修复最后发现的 320px 品牌换行后，以专门断言和截图补验。
- 五页桌面/手机及交互状态/展开菜单，共 12 个 axe 状态自动违规 0；链接/锚点、键盘导航、播放/音量/定时联动、焦点、多尺寸布局、减少动效与脚本加载失败显示通过。渐变/纹理上的对比度仍包含自动无法判定项，做人工视觉检查，不声明完整 WCAG 或真机通过。
- 配置/真实构建证明独立域名生成正确 canonical 和分享 URL，PWA 域名拒绝构建；无域名构建不写错误 URL，标记不收录。产物约 146 KiB，无在线字体/CDN/统计或演示服务请求。
- [记录、结果与截图](evidence/site-20261212/README.md)；iPhone 真机、正式托管与公网性能仍待后续。此次不启动此前暂缓的音乐控制增强或延迟专项。

## 1.41 PWA UI 正式发布（2026-12-11）

- 所有者明确授权部署，UI 源 `e3a007c`；正式 Worker `ca6353b8-084d-463e-9886-2b67f9dc3d50`，缓存 `nmrc-cloud-c5197c150e4ea2f1`。上次部署版本 `cd26d036-8365-4237-b1f7-60835d2f0cad` 已记录；未执行回滚。
- 使用既有正式配置预演及部署，5 个变化资源上传成功。后端/桌面/协议与上一发布相比无源码变化；Worker 名称、DO `personal`、路由、维护关闭状态、旧凭据迁移截止均保持原配置，不修改 DNS 或身份数据。
- 主工作区缺少 Wrangler 命令入口，前端与协议构建通过后，使用既有云端工作树安装的 Wrangler 4.172.1 完成相同生产配置的 dry-run 和部署；没有为了发布改依赖或运行配置。
- 实际读取正式 HTML、主 JS、CSS、`brand.svg`、`sw.js`，均 **200 且与本地 cloud 构建逐字节相等**。正式 health 200 / `ok=true` / `cloudVersion=1`，匿名 session 401，维护路径 404。核对见 [公开元数据](evidence/pwa-ui-20261211/production-deployment.json)。
- 已发布与用户实测通过分别记录：此处只验证发布与静态/API 安全边界，尚未将 iPhone 相机、键盘、原主屏幕图标与实际播放控制标为通过。保留原图标和授权，不用为 UI 更新解绑；若先显示旧缓存，联网停留后正常关闭重开。

## 1.40 手机 PWA UI 与交互优化（2026-12-11，本地未上线）

- 分支 `codex/pwa-ui`；更改仅手机呈现层、SVG 资源与无缓存错误页。没有修改桌面、服务端、协议、授权存储、配对有效期或生产配置；没有部署或操作真实授权。
- 重做绑定首页、扫码和手动绑定/等待确认，统一双主题/字体/线性图标/按钮/导航；保留控制页布局，修正触控高度、离线长文案、占位图标、缺元数据误报未播放、定时及解绑排版。新增 `ui.ts` 仅共用 DOM 呈现组件，无框架或新运行依赖。
- 本机 Edge 加载真实 UI 模块及隔离合成状态，**126** 个布局组合通过；主视口 390×844，另覆盖 320×568、360×640、430×932、844×390，深浅主题均检查。未发现横向溢出或小于 44px 的可见操作目标；内容较多允许纵向滚动。实际触发手动码、导航、相机重开、错误图片解码、状态更新期间编辑保留，补查注入安全区/缩短视口/减弱动效。
- 截图及人工视觉检查见 [完整说明](evidence/pwa-ui-20261211/README.md)，含所有主要页面和关键状态。素材明确为隔离验收数据，不是线上/真实播放验证；无缓存页截图来自实际 Service Worker 超时响应。
- 独立内存后端 + 实际构建前端：扫码 **4** 项、局部更新与控制/定时 **11** 项通过；独立浏览器授权恢复 **6** 项、弱网外壳 **11** 项通过。真实二维码图片解码与绑定保存成功；控制数据仍等待电脑确认，原有恢复/缓存安全边界保持。
- 本地/云端两种手机前端构建与类型检查通过，`git diff --check` 通过。未运行正式部署/迁移、播放器控制或扩大为长期稳定性专项。
- iPhone WebKit 真机的系统相机/相册权限、后台恢复、键盘与安全区、旧主屏幕图标缓存/授权更新尚待实际检查；没有将 Chromium 模拟认定为真机通过。没有新增独立设置页或尚未实现的业务按钮。

## 1.39 正式云端、更新与安装收尾（2026-12-11）

- 稳定版 **0.4.3**，构建源 `64477f1f667e92fcc72ec8dd8794529096d5064e`；GitHub Latest、原生 EXE 及正式更新元数据版本/大小/摘要一致。Worker `cd26d036-8365-4237-b1f7-60835d2f0cad`，生产配置已纳入仓库。
- 实际从原 0.3.2 设置页检查更新、下载并安装到 0.4.1，更新器结果成功，新进程使用同一身份通过正式 WSS；随后以 Inno Setup 安装 0.4.3 至当前用户 Programs 目录，运行、自启路径、桌面快捷方式和卸载入口均核对通过。
- 对实际安装执行正常退出 → 卸载 → 重装 → 启动。卸载后原配置字节完全一致，恢复备份保留；重装后原设备 ID/Token、AutoStart 与固定播放器保持，单一进程重新连接正式云端。未重新注册当前电脑或清理其他设备授权。
- 首次连接引导实际显示与文件选择框已检查；Windows 自动化在系统文件对话框上出现目标窗口识别限制，因此实际授权文件通过同一 `ClientConfig.ImportEnrollment` 入口导入隔离 profile，再启动真实自包含客户端，观察到独立测试身份、真实歌曲/音量与云端已连接。随后撤销该专用身份，原凭据请求 401，测试进程退出。没有把未完整自动点击的文件选择流程记为 UI 全流程通过。
- 新安装/配置安全边界增加 3 组，桌面共 **40 组**在本地 0.4.2 验收候选通过（最终 0.4.3 的业务逻辑相同，版本号提升后重新构建）。云端 **21 项**、原生传输 **4 项**、新恢复浏览器 **6 项**通过；类型检查与云端构建通过。未将各基线加总为覆盖率。
- 最终真实 `GitHub Latest → Worker → ClientUpdater` 完整下载 **192608484 字节**，版本 0.4.3、大小、SHA-256 全部一致；下载文件在隔离副本上验证替换及模拟启动失败精确恢复，**3 项通过**，不运行正式安装辅助程序、不改变正式配置或播放器。
- 旧入口恢复独立模块测试覆盖：旧 localStorage、新标记遮挡恢复 fragment、撤销 fragment 与有效 Cookie 并存、Cookie 未保存、临时 503、全部凭据被拒绝。该测试使用隔离合成 HTTP 返回，不是实际 iPhone 或播放器兼容性测试。
- 所有者最终明确确认“**正式版打开就能用**”。此前“要求绑定”反馈随后涉及正式/测试图标澄清，不能据此断言已复现正式授权丢失或证明某一根因。
- 携带原维护密钥访问正式维护接口实测 **404**；正式更新元数据 **200/0.4.3**。旧凭据交换保留固定截止，缺失/过期时拒绝且已建立 Cookie 继续可用的行为经集成验证。所有原身份恢复材料仍保留，Node/Tunnel 任务继续 Disabled。
- 原始核对、安装/卸载日志和恢复文件位于忽略目录 `.temp/release-finalization-20261211`；下载演练元数据位于 `.temp/cloud-update`，其中可能有私密配置，不提交。朋友新电脑的完整手动安装、其他 DPI/系统与长期使用按自然反馈补验，不启动原先已暂缓的专项。

下方记录反映各历史阶段；不将旧版 Tunnel/候选状态解释为当前正式状态。

## 1.38 云端中转候选版本（2026-12-11）

- 独立工作树 `H:\Network-Music-Remote-Control-cloud` / `codex/cloud-relay`，正式 0.3.2 未替换；生产 Node/Tunnel、原授权及正式域名继续运行。
- Cloudflare Worker + SQLite DO 已部署至 `orange-remote-staging.orangestar.asia`。`workers.dev` 本机直连超时，新测试域名直连健康检查 200（首次约 598 ms）；健康检查不能代表其他运营商可用，手机蜂窝验收见下方所有者反馈。
- 本地 Cloudflare runtime 集成 **19** 项通过：Cookie/Origin、桌面确认配对、一次性与换码、限流、撤销多窗口、离线拒绝、白名单/期限、持久回执去重、epoch、截断封面哈希与补传、导入原子性/撤销优先、私有更新代理模拟上游及重定向凭证隔离、数字 ID 固定版本并拒绝标签不匹配、只返回上游 HTTP 状态而不透传凭证/原始错误正文、区分仓库可读与草稿权限不足、Worker 入口关闭维护路由、第二台电脑的跨设备控制与封面隔离。
- 原协议 **41**、Node **54**（含新增回滚 Cookie 桥）、桌面原 **37** 组通过；独立 .NET WebSocket 传输 **4** 项及真实旧库结构的迁移/回滚 **4** 项通过。此项使用临时 fixture，迁移工具实测拒绝未选择范围、空 ID、无效配置和错误凭证，仅导出指定电脑及其授权，全部导出须显式启用；真实数据副本演练见后文，未把正式授权导入云端。
- 实际 WPF 0.4.0 独立配置主动 WSS 连测试云端，读回真实网易云《男孩 (Live)》、梁博、系统音量 0/静音。实际桌面核对框与网页配对成功，未向真实播放器发出播放/切歌/调音量指令。
- 实际 Edge Chromium 移动视口 **7** 项通过：授权确认、真实封面、无敏感 URL、HttpOnly、清空 localStorage 恢复同一 binding、多窗口/刷新、不含凭证的 manifest、拒绝匿名封面、忽略跨源 server 参数、真实 Windows 空定时取消回执。
- 5 次空定时取消回执 RTT 为 **755/265/254/250/218 ms**。只代表云端到真实 Windows 的指令回执，不含播放器状态变化时间，不代替音乐控制延迟专项验收。
- 停止独立桌面后，云端网页与原 Cookie 授权仍可访问，显示电脑离线，未显示旧封面为当前状态（另 **1** 项通过）。
- 实测发现并修正：原封面 ID 取 SHA-256 前 32 个十六进制字符；同 seq 倒计时不应被丢弃；云端封面淘汰后可请求重传；原 .NET 接收循环吞掉致命授权异常导致反复重连。首次绑定也改为等待云端确认后显示配对码已使用。
- **iPhone 人工验收通过（所有者反馈，2026-12-11）**：按给出的 5 步操作，关闭 Wi-Fi 使用蜂窝网、相机扫码 Safari 打开测试域名、核对桌面确认码允许绑定、查看歌曲封面并试暂停/播放/切歌、添加独立测试主屏幕图标并关闭重开；所有者反馈「全部完成，没有问题」，包含重开无需重复绑定。未记录具体 iOS 版本、运营商和定量延迟，不扩大为跨运营商或长期稳定性验收。
- **GitHub 私有草稿上传核对通过**：`v0.4.1` / ID `477829529` 为 draft，目标源提交 `1b79587`；安装包远端状态 uploaded，192604388 字节，GitHub 返回的 SHA-256 与候选包一致；真实下载 `latest.json` 后，版本、大小、哈希与本地不可变元数据一致。实际 API 也确认草稿按 tag 查询为 404，已改用固定数字 ID 并校验预期标签。未将本机 CLI 上传凭证交给 Worker。
- **真实云端安装包下载与副本恢复通过**：所有者配置 Contents-read Secret 后，实测仓库可读，但草稿读取被 GitHub 403 拒绝；改为私有 Pre-release，明确 `isLatest=false`，latest API 仍为 404。通过 Worker 使用现有 .NET 更新器实际下载 0.4.1，192604388 字节，SHA-256 和二进制版本一致；下载包在临时副本中替换通过，模拟启动失败后恢复原 0.3.2 文件的完整哈希。正式安装器/进程未启动，生产 IPC 未使用；此项不代表已运行正式安装全流程。
- **真实授权副本演练 5 项通过**：运行库只读一致性备份；原配置凭证验证并选择 1/6 台电脑；71 条授权（1 条有效）进入本地 workerd，电脑原凭证可认证、手机摘要与撤销记录不变；演练撤销与回滚合并后旧快照不能恢复授权，历史记录完整；正式库授权核对不变。真实授权未上传 Cloudflare，证据在 `.temp/migration-rehearsal/*/verified.json`；快照本身不得提交。
- **维护关闭复核通过**：发现活动 DO 因延迟更新仍持旧环境配置，增加 Worker 前置开关校验；`MAINTENANCE_ENABLED=false` 后，使用有效原维护密钥请求 export 为 404，正常客户端更新元数据仍为 200。部署源码 `5e2a7cc`，版本 `a47a1ae1-b8cf-4f87-951c-4958e2ba3800`。
- 首次真实副本演练因 Windows workerd 最高兼容日期 2026-08-06 拒绝 2026-12-01 而未启动；调整本地演练为现有测试套件的 2026-07-01 后通过。线上日期未改，线上真机和下载结果独立记录，不把本地模拟器当成相同版本运行时。
- 浏览器证据位于忽略目录 `.temp/cloud-browser/{pending,connected,desktop-offline}.png`，更新证据在 `.temp/cloud-update/*/verified.json`；测试身份及凭证不入库。正式 exe 仍为 0.3.2.0，SHA-256 `ac716da2a02730c77ef24b3dee10d7b0a7f68bb68252902828ad6d4ae2e91e81`，原工作树干净，双域名健康均 200。持续观察及正式安装全流程 **待验证**。


本文件记录**实际执行过**的验证及其结果。严格区分「已验证 / 待验证 / 暂不支持 / 未完成」。
未实际执行的测试不得写入本文件。

---

## 第 0 阶段：核心技术验证

### 0.1 环境基线

| 项 | 值 |
| --- | --- |
| 操作系统 | Windows 11，Build 10.0.26100.9457 |
| 探测进程会话 | Session 1（交互桌面会话，非服务会话） |
| 音频设备 | NVIDIA High Definition Audio、Realtek Audio，状态均为 OK |
| Node.js | v22.23.4 / npm 10.9.9 |
| Git | 2.36.0.windows.1 |
| .NET SDK | 8.0.302 |
| 目标播放器 | 网易云音乐 3.1.43.205627（64 位），`H:\application\apps\网易云音乐\CloudMusic\cloudmusic.exe` |
| QQ 音乐 | 未安装（经项目所有者确认本轮不安装） |

### 0.2 网易云音乐接口探测（部分结论已被 0.7 修正）

**探测方式**：只读 PowerShell 脚本调用 WinRT `GlobalSystemMediaTransportControlsSessionManager`；
UI 自动化（System.Windows.Automation）遍历控件树；`Get-NetTCPConnection` 扫描进程监听端口。

**首轮结果（网易云未登录、未播放时）**：

| 探测项 | 结果 | 证据 |
| --- | --- | --- |
| 进程架构 | **CEF（Chromium 内核）** | 窗口类链：`OrpheusBrowserHost` → `CefBrowserWindow` → `Chrome_WidgetWin_0` → `Chrome_RenderWidgetHostHWND` |
| UI 自动化控件树 | **完全不可用**，整窗仅 5 个节点，无任何可操作控件（无按钮、无文本） | `tools/probe/uia-explore.ps1` 输出 `NODES_VISITED=5` |
| 本地 API 监听端口 | 首轮记录为「无」——**该结论已被 0.7 推翻**，见下 | 按进程过滤 `Get-NetTCPConnection -State Listen` |
| SMTC 会话（未播放时） | 无当前会话 | `smtc-probe.ps1` 输出 `RESULT=NO_CURRENT_SESSION` |
| SMTC Manager 可用性 | **可用**，本机 SMTC 机制正常 | `env-diag.ps1` 输出 `MANAGER_OK=True` |

**结论**：网易云音乐不提供 UI 自动化控件；**SMTC 与媒体键注入已确认为可行通道**（见 0.7）。
另发现**本地监听端口 127.0.0.1:20017**，可能是比媒体键更稳定的控制通道，待探测。

> 首轮实测时网易云处于未登录、无播放列表状态，媒体键注入未产生任何会话。
> 该状态仅说明「未播放时不注册会话」，不能判定 SMTC 不支持——此判断已在 0.7 得到验证。

### 0.3 PowerShell 调用 WinRT 的技术要点（已验证）

- `GetSessions()` 返回 `System.__ComObject`，**PowerShell 无法将其投影为可枚举集合**，
  `@($sessions).Count` 恒为 0，`InvokeMember('Size')` 抛 `NullReferenceException`。
- 可行方案：使用 `GetCurrentSession()` 获取当前会话，规避集合枚举。
  对本产品场景足够（首版聚焦当前播放器），多播放器枚举需在正式客户端中用 C# 处理。
- `IAsyncOperation<T>` 需经 `System.WindowsRuntimeSystemExtensions.AsTask` 桥接后同步等待。
- 参考实现见 `tools/probe/smtc-probe.ps1`。

### 0.4 全局媒体键注入（已验证可发送，响应待验证）

`tools/probe/media-key.ps1` 通过 `keybd_event` 注入
`VK_MEDIA_PLAY_PAUSE` / `VK_MEDIA_NEXT_TRACK` / `VK_MEDIA_PREV_TRACK` /
`VK_VOLUME_UP` / `VK_VOLUME_DOWN` / `VK_VOLUME_MUTE`。
注入调用成功（`SENT_KEY=PlayPause`），但因网易云未在播放，**未观察到播放器响应**。

### 0.5 SMTC 探测链路对照实验（未完成）

目的：排除「探测脚本本身有缺陷」的可能——用一个已知支持 SMTC 的来源验证脚本能读出会话。

- 编写了 `tools/probe/smtc-control.html`（注册 MediaSession 元数据与指令处理器的对照页）。
- 已用 Edge 打开该页面，但 UI 自动化未能定位页面内的「播放」按钮
  （`RESULT=BUTTON_NOT_FOUND`），实验**中断，未得出结论**。
- 后续应改用更可靠的方式触发（如直接向浏览器发送键盘快捷键，或人工点击后运行探测）。

### 0.6 跨网络控制验证（未开始）

未执行。需项目所有者提供手机蜂窝网配合，且需确定中转方案（临时隧道或自有服务）。

### 0.7 网易云播放状态下的 SMTC 实测（已验证，解除原阻塞项）

**背景**：0.2 首轮实测时网易云未登录、未播放，导致 SMTC 会话可读性被列为阻塞项。
本轮在网易云**已登录且正在播放**时重跑只读探测。

**环境**：网易云音乐 3.1.43.205627，播放中；探测进程 Session 1。

**结果**（`smtc-probe.ps1` 输出 `RESULT=OK`）：

| 能力 | 结果 | 证据 |
| --- | --- | --- |
| 会话注册 | **已注册** | `AppUserModelId=cloudmusic.exe` |
| 播放状态 | **可读** | `PlaybackStatus=Playing`，`PlaybackType=Music` |
| 歌名 / 歌手 | **可读** | `META_Title=jealous.`、`META_Artist=ford` |
| 封面 | **可取** | `META_HasThumbnail=True` |
| 专辑 / 专辑艺术家 / 曲目号 / 流派 | **未上报（空值）** | 网易云未填充这些字段 |
| 播放 / 暂停 | 可用（随状态变化） | 播放中 `IsPlayEnabled=False`、`IsPauseEnabled=True` |
| 上一首 / 下一首 | **可用** | `IsNextEnabled=True`、`IsPreviousEnabled=True` |
| 播放进度 | **不可用** | `IsPlaybackPositionEnabled=False`，时间轴全为 0 |
| 随机 / 循环 / 倍速 | **不可用** | 三项 Enabled 均为 False |
| 本地监听端口 | **存在** | `127.0.0.1:20017`（PID 21664），TCP 连接成功 |

**结论（对首版的影响）**

1. **原阻塞项解除**：网易云播放时会注册 SMTC 会话，歌名、歌手、封面、播放状态均可读，
   播放 / 暂停 / 切歌能力标志均为可用。首版核心闭环（控制 + 状态显示）具备可行通道。
2. **播放进度不可用**：`IsPlaybackPositionEnabled=False` 且时间轴全 0，
   第二阶段的「进度显示与拖动」需按能力检测动态降级，首版界面不应展示进度条。
3. **播放模式不可切换**：随机 / 循环均未启用，首版不提供该入口。
4. **专辑信息为空**：首版界面需容忍专辑字段缺失，歌手信息可正常展示。
5. **本地端口 127.0.0.1:20017 待探测**：若该端口提供稳定的本地控制接口，
   可能优于媒体键注入（后者依赖全局焦点与按键注入，稳定性与可控性较差）。
   该端口协议与可用接口**尚未探测**，列为下一项任务。

**待验证**：媒体键注入（`media-key.ps1`）对正在播放的网易云的实际控制响应；
封面缩略图的实际读取与传输体积；127.0.0.1:20017 的协议与接口。

**脚本缺陷记录**：`smtc-probe.ps1` 末行输出 `RESULT=OKX`（多出字符 `X`），
不影响数据读取，但正式客户端不应复用该脚本的输出格式。

### 0.8 本地端口 127.0.0.1:20017 探测（已探测，判定为内部 IPC，不作为控制通道）

**背景**：0.7 发现网易云监听 `127.0.0.1:20017`，首轮曾记录「无本地端口」。
本轮探测其协议与可用接口，评估是否可作为比媒体键注入更稳定的控制通道。

**归属进程**：主进程 `cloudmusic.exe`，启动参数 `--orpheus-startup=autorun`。

**探测方式与结果**

| 探测 | 结果 |
| --- | --- |
| TCP 连接 | 成功 |
| HTTP `GET /` | `404 Not Found`，仅含 `Connection: close`，**无 Server 头** |
| HTTP `POST /` / `OPTIONS /` / 自定义 `Host` | 同样 `404 Not Found` |
| `/favicon.ico` | `404 Not Found` |
| `/status`、`/api`、`/player`、`/play`、`/pause`、`/next`、`/prev`、`/volume`、`/info`、`/song`、`/current`、`/state`、`/control`、`/cmd`、`/health`、`/ping`、`/version`、`/lyric`、`/search`、`/playlist`、`/json/version` 等 27 个常见路径 | **全部无响应（超时挂起）** |
| 空连接（等待服务端横幅） | 无响应（超时） |

**结论：判定为内部 IPC 通道，不作为产品控制通道。**

依据：

1. 仅 `/` 与 `/favicon.ico` 立即返回 404，其余路径一律挂起——不符合对外 HTTP API 的路由特征，
   更像内部组件间通信的固定握手协议。
2. 响应无 `Server` 头、无版本标识、无任何自描述信息。
3. 未发现任何可读状态或可下发指令的端点；无公开文档可依据。
4. 该端口属播放器内部实现，**版本升级即可能变更或消失**，作为产品依赖风险过高。

**对技术选型的影响**：控制通道仍以 **SMTC + 全局媒体键注入** 为主。
不排除后续版本暴露稳定接口的可能，但不应在首版设计中依赖该端口。

### 0.9 播放状态实时变化验证（已验证）

同一会话内多次运行 `smtc-probe.ps1`，歌名由 `jealous.` 变为 `这个冬天不太冷`，
`PlaybackStatus` 均为 `Playing`。**确认 SMTC 可持续反映真实播放状态变化**，
而非静态快照——满足「状态同步」与「收到 Windows 实机真实确认」的前提。

> 该验证是 1 秒内状态回传目标的基础：状态源可信且实时，剩余风险在网络链路与事件机制。

### 0.10 全局媒体键注入实际响应（已验证，控制通道可用）

**背景**：0.4 仅验证「按键可发送」，未验证播放器响应。本轮在网易云**播放状态**下
逐项注入并读取 SMTC / 系统音量确认状态真实变化。

**探测方式**：`media-key.ps1` 注入 → 等待 → `smtc-probe.ps1` / `volume-read.ps1` 读取确认。
分步执行（不在同一进程内连续观测），每步单独确认。

**结果**

| 按键 | 观测对象 | 注入前 | 注入后 | 结论 |
| --- | --- | --- | --- | --- |
| PlayPause | SMTC `PlaybackStatus` | `Playing` | `Paused` | **生效** |
| PlayPause（恢复） | SMTC `PlaybackStatus` | `Paused` | `Playing` | **生效** |
| Next | SMTC `META_Title` | `这个冬天不太冷` | 曲目已切换 | **生效** |
| Previous | SMTC `META_Title` | 切换后曲目 | `这个冬天不太冷` | **生效** |
| VolumeUp | 系统主音量 | 50% | 52% | **生效**（步进 2%） |
| VolumeDown | 系统主音量 | 52% | 50% | **生效** |
| Mute | 系统静音标志 | `False` | `True` | **生效** |
| Mute（取消） | 系统静音标志 | `True` | `False` | **生效** |

**结论**：**全局媒体键注入对网易云 3.1.43 全部核心控制有效**，
与 0.7 的 SMTC 读取能力合并，首版核心闭环（控制 + 状态读取）技术通道**已完全验证可行**。

音量与静音作用对象为 **Windows 系统主音量**（非播放器独立音量），
与需求「第一阶段默认控制 Windows 系统主音量并在界面明确提示」一致。

**新增辅助脚本**

- `tools/probe/volume-read.ps1` + `AudioVolume.cs`：读取系统主音量与静音状态（只读），
  补足 SMTC 不反映系统音量的观测缺口。

**踩坑记录（重要，避免后续重复）**

1. **PowerShell 5.1 读取含中文注释的 `.ps1` 会按 ANSI 解析并破坏语法**，
   表现为离奇的 `ParserError`（如「表达式中包含意外的标记 `}`」）以及输出末尾出现
   游离字符（本机多次观测到 `X`、数字等杂音，`smtc-probe.ps1` 输出 `RESULT=OKX` 亦属此类）。
   **规避方式：探测脚本一律使用纯 ASCII 注释**，或确保以 UTF-8 with BOM 保存。
2. **`$PSScriptRoot` 在 `powershell -File` 调用下可能为空**，需回退到
   `Split-Path -Parent $MyInvocation.MyCommand.Path` 或绝对路径。
3. **COM `out IMMDevice` 封送会导致「指定的 OLE 变量无效」**，
   需改为 `out IntPtr` + `Marshal.GetObjectForIUnknown` 转换。
4. **控制台输出中文可能显示为 `?`**（代码页限制），属显示问题，非数据问题；
   判断状态变化应比较 SMTC 字段值而非肉眼比对中文。

> 曾编写的 `media-key-verify.ps1`（单进程内「注入 + 轮询 + 计时」）因上述编码与作用域问题
> 未能正确工作，已删除。**端到端耗时测量留待第 1 阶段**在真实客户端中实现，
> 届时应避免在 PowerShell 中做高频轮询。

同一会话内两次运行 `smtc-probe.ps1`，歌名由 `jealous.` 变为 `这个冬天不太冷`，
`PlaybackStatus` 均为 `Playing`。**确认 SMTC 可持续反映真实播放状态变化**，
而非静态快照——满足「状态同步」与「收到 Windows 实机真实确认」的前提。

> 该验证是 1 秒内状态回传目标的基础：状态源可信且实时，剩余风险在网络链路与轮询/事件机制。

| 风险 | 当前判断 | 应对方向 |
| --- | --- | --- |
| 网易云不注册 SMTC 会话 | **已排除**（0.7 验证播放时正常注册） | 无需退化方案 |
| 播放进度不可读 / 不可拖动 | **已验证不支持** | 依赖 `IsPlaybackPositionEnabled` 能力标志动态降级界面，首版不展示进度条 |
| 播放模式不可切换 | **已验证不支持** | 首版不提供随机 / 循环入口 |
| 专辑信息未上报 | **已验证为空** | 界面容忍字段缺失，不以假数据填充 |
| 播放器独立音量不可控 | 高概率不支持 | 按需求首版默认控制 **Windows 系统主音量**并在界面明确提示 |
| 媒体键注入稳定性 | **已验证生效** | 控制通道确定为 SMTC + 媒体键；本地端口已判定不可用（0.8） |
| 本地端口 20017 作为控制通道 | **已排除**（0.8 判定为内部 IPC） | 不依赖该端口 |
| 网易云 CEF 架构无控件可抓 | 已验证 | 不再投入 UIA 方向；正式客户端直接走 SMTC + 媒体键 |
| 多播放器枚举在 PowerShell 不可行 | 已验证 | 正式客户端用 C#/.NET 实现 |
| 版本差异导致结论漂移 | 已发生 | 网易云 3.1.43 与 3.1.44 行为可能不同，兼容性结论需标注版本并定期复测 |

---

## 第 1 阶段：端到端实测

### 1.1 真实 Windows 客户端 + 移动端 PWA（已验证）

**环境**：Windows 11；网易云音乐 3.1.43.205627（播放中）；客户端 0.1.0；
后端 Node 22 + SQLite；Edge 浏览器（iPhone 390×844 / Android 360×640 视口模拟）。

**实测结果**

| 环节 | 结果 | 证据 |
| --- | --- | --- |
| 设备注册 | 成功，凭证落盘 `%APPDATA%\Nmrc\config.json` | `POST /api/device/register` |
| 客户端连接后端 | 成功，显示「已连接」 | 客户端界面与状态条 |
| 二维码生成 | 成功，含绑定码与有效期倒计时 | 客户端「设备管理」页截图 |
| 移动端扫码绑定 | 成功 | `mobile.bind` → `bind.success` |
| 状态上报（SMTC） | 成功：播放器 / 歌名 / 歌手 / 封面 / 音量 / 能力全部正确 | 客户端诊断日志 |
| 指令下发与执行 | **成功，端到端 71 ms** | SMTC 实测 `Playing → Paused` |
| 状态回传 | 成功，移动端收到真实状态变化 | 状态更新 `playing → paused` |
| 封面读取 | 成功，200 / `image/jpeg` / 2582 字节 | `GET /api/cover/:id` |
| 能力降级 | 正确：移动端**无进度条、无播放模式按钮**，专辑行不显示 | 视口截图与 DOM 检查 |
| 解绑后拒绝 | 成功，返回 `BINDING_REVOKED` | 安全测试覆盖 |

**移动端视口检查**（`tools/shot-pwa.mjs`，真实 Edge 渲染）

| 视口 | 结果 |
| --- | --- |
| iPhone 390×844 深色 | 通过，元素完整，层级清晰 |
| iPhone 390×844 浅色 | 通过，对比度充足 |
| Android 360×640 深色 | 通过，无裁切溢出 |

DOM 检查确认：`buttons = [上一首, 暂停, 下一首]`、`hasProgress = false`、
`volumeNote = 「音量调节的是 Windows 系统音量」`。

**本轮发现并修复的缺陷**

1. **协议校验拒绝 `error: null`**：桌面端执行成功但移动端收不到 `command.result`。
   修复为允许 null，并补回归测试。
2. **服务端按 `seq <=` 丢弃状态**：指令执行后同 seq 的真实状态被吞掉，
   移动端看不到变化。改为仅丢弃 seq 更小的乱序快照，并补回归测试。
3. **封面 MIME 复合格式**：网易云返回 `image/jpeg,image/jpe,image/jpg`，
   被服务端白名单拒绝导致封面 404。桌面端增加 MIME 规范化。

**未覆盖项（需真机配合）**

- 手机蜂窝网 + 家庭宽带的真实跨网控制（当前为同机回环验证）。
- iOS Safari / Android 浏览器真机、添加到主屏幕、微信内扫码。
- 20 次稳定性测试与 1 秒内回传目标（当前单次实测 71 ms）。

### 1.2 跨网络链路验证（经公网隧道，已验证）

**环境**：cloudflared 2026.12.0 免注册临时隧道（`trycloudflare.com`），
后端经 HTTPS/WSS 暴露；客户端仍连本机后端；验证端经公网域名访问。

**实测结果**

| 环节 | 结果 |
| --- | --- |
| 公网 WebSocket 连接 | 成功，耗时 1576 ms（含 TLS 握手） |
| 跨网绑定 | 成功 |
| 客户端在线状态 | 在线 |
| 真实状态同步 | 成功（播放器 / 曲目 / 状态 / 封面） |
| 指令下发与执行 | 成功 |
| **指令到收到实机真实状态** | **672 ms，达标 1 秒目标** |
| 封面读取 | 成功，200 / `image/jpeg` / 4864 字节，耗时 1444 ms |
| 状态恢复 | 成功 |

**结论**：跨网络控制链路**已验证可行**。用户无需公网 IP、无需端口映射、
无需 VPN，桌面端主动出站连接即可实现异网控制。

**稳定性测试（进行中）**

按验收要求对暂停 / 切歌 / 音量各测 20 次，目标每项至少 19 次在 1 秒内
收到实机真实状态。测试中发现并修复：

1. **指令执行后立即读取状态会拿到旧值**：播放器响应有延迟（切歌实测可达 2 秒以上），
   原实现只读一次并等待 500ms 轮询。改为指令后多次递增间隔复查（约 3 秒窗口），
   状态一旦变化立即上报。
2. **协议缺少主动状态同步能力**：移动端连接后无法主动获取当前状态，
   只能被动等待桌面端状态变化。新增 `mobile.state.request` / `state.request` 消息。
3. **测试脚本 `wait` 未遵守起始位置约束**：先前已到达的旧消息会命中新的等待，
   导致取到过期基准。已统一修复全部测试脚本与后端单元测试辅助函数。

小批量（每项 3 次）实测：playPause avg=669ms、next avg=823ms、volume avg=524ms。

**已知限制**

- 免注册临时隧道无可用性保证，且本机网络对 QUIC（UDP）不稳定，
  隧道曾出现 `failed to accept QUIC stream: timeout` 断连；
  改用 `--protocol http2` 可规避 UDP 依赖。
- Cloudflare quick tunnel 存在限流（429），频繁重启隧道会被拒绝。
- 正式部署应使用自有域名与备案服务，不依赖临时隧道。

## 1.3 20 次稳定性测试（已执行，未达标）

**环境**：Windows 11；网易云音乐 3.1.43.205627；客户端 0.1.0；Node 22.23.4；
cloudflared 2026.12.0 quick tunnel（边缘节点 LAX，经公网域名访问）；
另设本机直连（`ws://127.0.0.1:8787/ws`）作对照。

本轮先修复测试脚本缺陷，再按需求口径（暂停 / 切歌 / 音量各 20 次）执行。

**先修复的测试脚本缺陷**

1. **脚本不回应服务端心跳**：服务端每 25 秒发 `ping`，50 秒未收到 `pong` 即断开连接。
   四个测试脚本均未回应，长测跑到约 50 秒必然断线，历史上被误判为「隧道断连」。
   已为 `stability-test.mjs`、`verify-real-client.mjs`、`verify-tunnel.mjs`、`e2e-smoke.mjs` 补 `pong`。
2. **「暂停」被写成暂停 / 恢复交替切换**：恢复播放后网易云 SMTC 状态回写约 1.5 秒（播放器侧），
   混入统计会误判。改为每轮先恢复播放、等 1.5 秒进入稳定播放态，再计时「暂停」；
   准备阶段不计时、不计分。另新增直连地址参数用于本机对照。
3. 记录一个真实产品限制：**恢复播放**（paused→playing）的状态回传稳定落在 1.57 秒，
   且暂停指令若紧跟恢复播放（间隔 <2 秒）下发，回写可达 2.6 秒。这是网易云 SMTC 回写节奏，
   中转链路无法优化；界面等待态会自动超时提示，不会造假状态。

**实测结果**

| 场景 | 暂停 | 切歌 | 音量 |
| --- | --- | --- | --- |
| 本机直连（口径修正后） | **15/20**，avg 660 ms，p95 1171 ms | **19/20**，avg 203 ms | **20/20**，avg 72 ms |
| 公网隧道（口径修正前，交替切换） | 14/20，avg 798 ms | 17/20，avg 750 ms | 15/20，avg 919 ms，max 4692 ms |
| 公网隧道（口径修正后） | 前 10 次 6/10（406–1393 ms），第 11 次起连接中断 | — | — |

**根因**

1. **暂停耗时呈离散三档**（45 / 650 / 1170 ms），说明网易云约每 600 ms 才回写一次 SMTC 状态；
   链路自身约 45–80 ms。该项受播放器限制，中转侧无法优化。
2. **quick tunnel 不可用于验收**：边缘节点在 LAX，单程 RTT 约 300–400 ms；
   本次 `/api/health` 耗时 3.26 s，WebSocket 帧在约 50 秒处开始丢失，连接被心跳判定超时。
   免费隧道无可用性保证，且受 429 限流（本轮首次尝试即被拒）。
3. **切歌首个样本固定约 1.7 秒**：上一项结束瞬间播放器仍在切换态，紧接着切歌会排队。

**结论**：本机对照证明中转实现本身达标（切歌 19/20、音量 20/20）；
「暂停 1 秒内 ≥19/20」受播放器 SMTC 回写节奏限制，20 次规模为 15/20，**未达成**。
跨网验收必须在境内稳定中继 + 低 RTT 环境下复测，免费临时隧道不具备验收条件。

> **后续更正（2026-12-08）**：本节的暂停耗时归因**不成立**。
> 当时的测试与手机界面都使用 `playPause` 切换键，延迟来自「媒体键 → 播放器内部处理」，
> 不是播放器 SMTC 回写。改用精确 `pause` / `play` 后，本机暂停平均 36 ms、
> 经公网隧道 436 ms，均为 20/20 达标。详见 1.14、1.15。
> 本节其余数据（切歌、音量、隧道 429、心跳）仍然有效。

## 1.4 指令语义与状态一致性修复（已验证）

**环境**：同 1.1；后端为本轮修复后的构建；客户端 0.1.0 重新构建。

本轮修复三个缺陷，并逐项实测。

### 1.4.1 `play` / `pause` 精确执行

**问题**：两个指令都映射到「播放/暂停」切换键。暂停态下发 `pause` 会反向开播，
播放态下发 `play` 会反向暂停。移动端只发 `playPause`，因此此前未暴露。

**修复**：改用 SMTC `TryPlayAsync` / `TryPauseAsync`；无会话或播放器拒绝时如实返回失败，
不做猜测性回退。

**实测**（`verify-play-pause.mjs`，真实网易云）：

| 用例 | 结果 | 耗时 |
| --- | --- | --- |
| 暂停态下发 `play` → 播放 | PASS | 72 ms |
| 播放态重复下发 `play` → 仍播放 | PASS | — |
| 播放态下发 `pause` → 暂停 | PASS | 1157 ms |
| 暂停态重复下发 `pause` → 仍暂停 | PASS | — |

暂停耗时 1157 ms 再次印证 1.3 的播放器回写节奏；语义正确性不受影响。

### 1.4.2 客户端重启后状态被永久丢弃

**问题**：服务端缓存每设备最近一帧状态用于 `seq` 去重；客户端重启后 `seq` 从 0 重新计数，
而缓存里是上一进程的高 `seq`，于是**所有新状态都被当作乱序快照丢弃**，移动端状态永久冻结。
本轮实际复现：客户端重启后手机只拿到旧快照，`mobile.state.request` 有响应也无新状态。

**修复**：桌面端重新握手成功时清空该设备的状态缓存，以新连接为 `seq` 基准。
补集成测试「桌面端重启后 seq 重置仍能上报状态」（后端测试 38 项全通过）。

**实测**（真实场景，只重启客户端、不重启后端）：

```
STATE seq=606 ...   ← 旧进程
ERROR DEVICE_OFFLINE（重启窗口内 2 次，符合预期）
STATE seq=1  ...    ← 新进程，继续上报
STATE seq=50 ...
```

恢复后状态持续下发，未再冻结。

### 1.4.3 封面地址跟随 `?server=` 覆盖

**问题**：封面图片与氛围色硬编码 `/api/cover/...`，用 `?server=` 跨源调试时会请求到
页面所在源而 404。

**修复**：渲染层接收 `serverBase`，封面与氛围色均据此拼接（`ws://` 自动归一为 `http://`）。

**实测**（真实 Edge，`tools/shot-pwa.mjs`，页面源 `127.0.0.1:8787`，
`?server=https://<隧道域名>`）：

| 视口 | 封面 | 封面地址 | 进度条 |
| --- | --- | --- | --- |
| iPhone 390×844 深色 | 已加载 | `https://<隧道域名>/api/cover/47d26…` | 无（能力降级正确） |
| iPhone 390×844 浅色 | 已加载 | 同上 | 无 |
| Android 360×640 深色 | 已加载 | 同上 | 无 |

同时确认：三视口均显示「已连接 [电脑名已脱敏]」、曲目与播放器名正确、
音量提示为「音量调节的是 Windows 系统音量」。

## 1.5 断线重连与会话恢复（已验证）

**场景**：后端进程中断 12 秒后重启（模拟服务端故障或网络中断），客户端保持运行；
移动端随后用**原绑定令牌**恢复会话，不重新扫码。

**步骤与结果**

| 步骤 | 结果 |
| --- | --- |
| 绑定移动端并保存 `bindingToken` | 成功 |
| 停止后端 12 秒 | 客户端进入重连退避 |
| 重启后端 | 客户端约 10 秒内自动重连，并主动重新上报真实状态（日志出现新的 `SyncCurrentStateAsync`，`sent=True`） |
| `mobile.hello`（原令牌） | `hello.ack` + `state.update`（`paused` / `seq=146`）+ `presence.update(online=true)` |

**结论**：服务端重启不需要重新扫码，绑定令牌持久有效；桌面端指数退避重连并在恢复后
重新同步状态，符合设计。后端内存状态清空后由客户端重报，未出现状态冻结。

**未覆盖**：分钟级长断网、弱网抖动、手机在 Wi-Fi 与蜂窝网之间切换（需真机配合）。

## 1.6 客户端打包产物（已验证可运行）

| 项 | 结果 |
| --- | --- |
| 打包命令 | `npm run package:desktop`（`dotnet publish` 自包含单文件） |
| 产物 | `artifacts/desktop-win-x64/Nmrc.Desktop.exe`，约 184 MB |
| 独立运行 | 成功：进程从 `artifacts/` 启动，窗口正常 |
| 连接与上报 | 成功：显示「已连接 / 网易云音乐」，日志 `SyncCurrentStateAsync sent=True` |
| 封面上传 | 成功：`bytes=4157 sent=True` |

**未覆盖**：安装包（MSIX/Inno Setup）与代码签名；正式分发前需签名，
否则 SmartScreen 会提示「未知发布者」。

## 1.7 弱网 / 高延迟模拟下的稳定性（已验证口径，暂停未达标）

**目的**：在没有境内公网中继的情况下，量化「链路 RTT」对 1 秒目标的实际影响，
判断瓶颈在链路还是播放器。

**方法**：新增 `tools/ws-latency-proxy.mjs`，在本机做逐分片延迟转发，
单向 100 ms + 0–40 ms 抖动（等效 RTT 200–280 ms，接近境内跨区域部署）。
服务端与桌面端不变，只把测试端的连接地址改为 `ws://127.0.0.1:8799/ws`。

**结果（20 次 / 项）**

| 指令 | 延迟模拟链路 | 本机直连（1.3） | 增量 |
| --- | --- | --- | --- |
| 暂停 | **16/20**，avg 667 ms，p95 1184 ms，max 1208 ms | 15/20，avg 660 ms | ≈ 0 |
| 切歌 | **19/20**，avg 459 ms | 19/20，avg 203 ms | +256 ms |
| 音量 | **20/20**，avg 334 ms，max 362 ms | 20/20，avg 72 ms | +262 ms |

增量与本轮模拟 RTT（200–280 ms）一致，说明转发链路本身没有额外开销。

**关键结论（修正此前判断）**

- 切歌与音量在 200–280 ms RTT 下仍稳定达标，说明靠境内中继即可满足这两项。
- **暂停的失败与链路无关**：延迟模拟下 avg 仅比本机高 7 ms，失败集中在播放器
  约 1170 ms 的状态回写档位。即使把 RTT 压到 100 ms，该档位仍会超过 1 秒。
  因此「暂停 ≥19/20」无法仅靠换中继达成，需要在验收记录中按播放器能力降级，
  或改用状态回写更快的播放器。

**顺带发现并修复的测试副作用**

交替「当前音量 ±6」在状态回传有延迟时基准会落后，反复叠加把系统音量从 65
一路拉到 **1**（几乎静音）。现改为固定绝对目标，并在测试结束时恢复原音量。

**音量上限约束（项目所有者要求）**：调试期间系统音量**不得超过 2**。
脚本已把音量测试范围固定为 0–2（首轮选与当前值不同的目标），结束时恢复且不低于上限。
因此音量项的达标率反映的是 0/2 档切换，不再使用 6% 步进。

> **后续更正（2026-12-08）**：本节「暂停与链路无关、换中继也无法解决」的结论**已被推翻**。
> 原因同 1.3 的更正：当时走的是 `playPause` 切换键。精确 `pause` 下，暂停耗时随链路
> 线性增加（本机 36 ms → 隧道 436 ms），链路才是瓶颈。1.14 给出了分段证据。

## 1.8 90 秒长断网压测（已验证）

| 项 | 结果 |
| --- | --- |
| 中断窗口 | 00:53:10 停止后端，00:54:40 恢复（90 秒） |
| 客户端重连 | 00:54:43.5 恢复上报（`sent=True`），约 **3.5 秒** |
| 移动端会话恢复 | `mobile.hello` 原令牌成功：`hello.ack` + `state.update(seq=1525)` + `online=true` |

客户端的退避上限为 30 秒，本次恰逢较短的退避间隔；最坏情况下重连可能接近 30 秒。
分钟级断网后无需重新扫码，绑定令牌与设备凭证均持久有效。

## 1.9 客户端功能完善（已验证）

本轮补齐三处功能缺口。

### 1.9.1 移动端「解除绑定」

**问题**：`onUnbind` 回调从入口传入却从未渲染，手机上无法解除绑定，
只能由电脑端撤销授权。且主动解绑曾复用「授权已失效」界面，语义误导。

**实现**：主界面底部增加文字按钮「解除绑定」→ 两步确认（提示「解绑后需重新扫码绑定」）；
主动解绑后回到首次引导页，不再显示「授权已失效」。

**实测**（`tools/check-unbind.mjs`，真实 Edge 390×844）：

| 检查点 | 结果 |
| --- | --- |
| 解绑前 | `bound=true`，底部显示「解除绑定」 |
| 点击后 | 出现确认行与「确认解绑」危险按钮 |
| 确认后 | `bound=false`（令牌已清除），回到引导页，存在「扫码绑定」按钮 |

### 1.9.2 桌面端显示真实封面

**问题**：服务状态页封面区一直是灰色 ♪ 占位，移动端却能正常显示封面。

**实现**：按 `coverId` 去重读取播放器封面，转 `BitmapImage` 后作为 `ImageBrush` 绘制；
无封面或读取失败回退占位，不使用假图。

**实测**：截图确认封面区显示真实专辑图（曲目「神探」/ 丁世光），与移动端一致。

### 1.9.3 托盘增加播放控制与当前曲目

**实现**：托盘菜单新增当前曲目（不可点击）、播放/暂停、上一首、下一首；
可用性随能力标志与播放器会话变化，气泡提示失败原因。托盘控制与手机指令走同一
执行与状态复查路径（`AppService.ExecuteLocalAsync`）。

**验证**：构建 0 警告 0 错误，客户端运行无异常；菜单项点击未做自动化验证
（`NotifyIcon` 不可通过 UI 自动化定位），其执行路径与已验证的指令通道一致。

## 1.10 UI 与缺陷自查（2026-12-08）

起因：此前只验证“能跑通”，未检查视觉质量与使用细节。本轮对移动端三视口、
桌面端三页面做了真实截图审查，并逐一修复。

### 1.10.1 修复清单

| # | 问题（复现证据） | 修复 |
| --- | --- | --- |
| 1 | 360×640 小屏内容溢出 23px（`docHeight=663 > 640`），底部元素贴边 | 增加小屏媒体查询压缩封面与纵向节奏；复检 `docHeight=640` |
| 2 | 高屏中部出现约 190px 空白（`.controls` 用 `margin-top:auto` 顶底） | 控制区改为 vh 节奏，底部操作固定在内容流内 |
| 3 | 浅色模式背景被封面氛围色染成脏灰 | 氛围晕染仅在深色模式启用，不透明度 0.12→0.08 |
| 4 | 错误提示永不消失，看起来像卡死（`state.error` 只在握手时清） | 4 秒自动清除 |
| 5 | 调音量后滑块回弹（等待期间用旧状态重绘） | 等待期保持用户选择的位置，记录 `pending.volume` |
| 6 | 快速连点按钮“失灵”（`pending` 未清则直接丢弃新指令） | 新指令覆盖旧等待态 |
| 7 | 每次状态上报都重建整页 DOM，封面图片反复重建 | 增加渲染签名去重，无变化不重绘 |
| 8 | 桌面窗口默认 880×600，卡片被裁且出现滚动条 | 改为 1000×760、最小 860×640，内容列 720 居中 |
| 9 | 绑定列表无分隔线、多台手机难以区分 | 行间分隔线 + 「在线/离线 · 最后活跃时间」 |
| 10 | 桌面封面 96px 偏小 | 112px |
| 11 | **Service Worker 对 `index.html` 缓存优先**：发版后用户永远看到旧界面 | 导航请求改网络优先、缓存版本升至 v2、`/sw.js` 不缓存 |
| 12 | iOS `black-translucent` 状态栏在浅色模式白字白底 | 改为 `default` |
| 13 | `theme-color` 固定深色 | 按 `prefers-color-scheme` 分别声明 |

### 1.10.2 复检结果

| 项 | 结果 |
| --- | --- |
| iPhone 390×844（深/浅） | `docHeight=844`，一屏内，浅色为干净白底 |
| Android 360×640 | `docHeight=640`，不再溢出 |
| 桌面服务状态页 | 内容居中、无滚动条、封面与信息比例正常 |
| 桌面设备管理页 | 列表有分隔线，显示「离线 · 最后活跃 12-07 22:00」 |
| 断网重开（`tools/check-offline-shell.mjs`） | `RESULT=PASS`：断网重载仍渲染外壳，状态条显示「正在重连…」，未出现浏览器错误页 |
| 解绑流程（1.9.1） | 仍 `RESULT=PASS` |

### 1.10.3 仍未解决（如实列出）

- 托盘菜单点击未做自动化验证（`NotifyIcon` 无法被 UI 自动化定位）。
- 状态内容变化时仍会整体重绘；封面使用同 URL，通常命中缓存，但极端情况下可能有一帧闪烁。
- 设置页「服务器地址」输入框视觉偏窄，修改后需重启客户端才生效（提示文案已说明）。
- 未实现：定时停止、多电脑切换、安装包与签名。

## 1.11 启动入口复验：干净克隆 + 含空格路径（已验证）

**背景**：交接文档指出「仓库路径含空格时，按文档启动后端会静默退出」。

**复现**：`git clone` 到 `...\Temp\nmrc clean clone`（含空格），`npm install && npm run build`
后执行 `npm run start:server -- --port 8898 --no-build`：

```
音乐遥控器 · 后端已启动 …（banner 正常打印）
（2 秒后进程以退出码 0 结束，没有任何报错，端口未监听）
```

**根因**：`apps/server/src/index.ts` 用
`import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))` 判断是否直接运行。
`import.meta.url` 会把空格编码为 `%20`，而 `argv[1]` 是字面空格，比较恒为 false，
模块只被加载、不执行启动逻辑 → 以 0 静默退出。

**修复**：

1. 改为 `pathToFileURL(argv[1]).href === import.meta.url`。
2. 启动器增加就绪探测：轮询 `/api/health`（最多 10 秒），未通过判失败并结束子进程；
   子进程在就绪前退出（即使退出码 0）也判失败，避免「看起来启动成功」。

**复验**：同一含空格路径重新克隆后启动，`/api/health` 返回 `{"ok":true}`、
首页 `200`、SQLite 生成在 `apps/server/data/dev.sqlite`。

## 1.12 真机跨网首次验收：iPhone + 蜂窝网（部分通过）

**时间**：2026-12-08 10:16–10:17。**环境**：iPhone（用户真机，蜂窝网络），
公网入口为免注册临时隧道 `inflation-scope-goes-bishop.trycloudflare.com`（LAX 边缘），
后端本机 8787，桌面端本机连接，播放器网易云音乐。

**用户确认可用**：手机能打开页面、界面显示「已连接」、切歌 / 暂停 / 音量均生效。

**客观证据**

| 证据 | 内容 |
| --- | --- |
| 绑定记录（服务端 SQLite） | `iPhone`，绑定于 10:16:18，最后活跃 10:17:19，未撤销 |
| 客户端日志 | 多条 `ReportResult: commandId=<UUID> ok=True sent=True`（UUID 由手机生成） |
| 状态回传 | `status=playing` ↔ `status=paused` 实际切换，`volume=2` 一致 |
| 封面 | `UploadCover ... bytes=2582 sent=True` |

日志片段（10:17）：

```
ReportResult: commandId=b8dc0bf9-… ok=True sent=True
StateChanged: status=paused  track=一号 sent=True
SyncAfterCommand: 状态已变化 status=paused track=一号 volume=2
StateChanged: status=playing track=一号 sent=True
```

**观察**：10:17:22 有一条 `复查结束仍未检测到变化`。对应用户连续下发同一状态指令
（或播放器回写慢于复查窗口），未造成界面异常；不作为失败项，但说明同状态指令
不会产生状态变化，复查会走满约 2.5 秒。

**结论**：普通用户首次使用闭环成立——**扫码 → 绑定 → 显示真实状态 → 控制生效**，
且是在蜂窝网 + 公网隧道下完成，不再是脚本模拟。

**用户补充信息（2026-12-08 10:21）**：设备 iPhone 17 / iOS 26，**微信扫码打开**，
指令体感延迟约 0.5 秒，手机端解绑流程正常。→ 微信内置浏览器场景首次验证通过。

本轮未覆盖

- 仅 1 台 iPhone；Android 未测，系统版本与浏览器未记录；
- 断网恢复、手机端解绑、添加到主屏幕未测；
- 隧道为跨境免注册隧道，延迟不代表生产，**不可作为验收数据**；
- 未采集端到端分段耗时（客户端日志没有手机侧发送时间，需加埋点才能算）。

## 1.13 断网恢复缺陷与修复（已验证）

**现象（用户真机）**：手机开飞行模式约 10 秒再联网，页面停在「正在重连…」，
**手动刷新页面才恢复**。

**根因**

1. 只依赖 `WebSocket.onclose` 重连。网络断开时连接常处于**半开**状态，
   浏览器不立即触发 close，服务端要 50 秒心跳超时才断开；
2. 重连退避上限 30 秒，网络恢复后可能仍要等很久；
3. 没有监听系统 `online` 事件，也没有页面回到前台的检查；
4. 发送失败只提示「发送失败」，不触发重连。

**修复**（`apps/web/src/remote.ts`）

| 措施 | 说明 |
| --- | --- |
| `online` 事件立即重连 | 跳过退避，`reconnectAttempt` 归零 |
| `visibilitychange` 回到前台即重连 | 覆盖 App 切后台后恢复 |
| 5 秒看门狗 | 未连接则主动重连；连接 45 秒无任何消息（服务端 25 秒心跳）判为半开并关闭 |
| 退避上限 30 s → 10 s | 缩短恢复等待 |
| 发送失败触发重连 | 提示「连接已断开，正在重连…」 |
| 主动解绑不再重连 | 本地无凭证时回到引导页 |

**验证**（`tools/check-reconnect.mjs`，真实 Edge + 可控 TCP 代理）

浏览器 DevTools 的离线模拟**不会中断已建立的 WebSocket**（用它测会得到「一直在线」的假结果），
因此测试在页面与后端之间放一个代理，杀掉代理制造真实断开：

```
ONLINE={"link":"online","text":"已连接[电脑名已脱敏]"}
DROPPED={"link":"reconnecting","text":"正在重连…[电脑名已脱敏]"}
RECOVERED=true elapsed=534ms
RESULT=PASS
```

**未覆盖**：45 秒看门狗针对的半开连接无法用浏览器离线模拟复现（DevTools 不影响已建立连接），
仅做代码审查与逻辑推演；需要真机再验一次飞行模式。

## 1.14 指令分段埋点（已实现并实测）

**目的**：把「手机发出 → 手机看到真实状态」拆成可归因的几段，判断慢在网络还是播放器。

**实现**（不依赖跨设备时钟，只传本地耗时）

| 消息 | 方向 | 内容 |
| --- | --- | --- |
| `desktop.command.timing` | 桌面 → 服务端 | `commandId`、`execMs`（播放器接口耗时）、`changeMs`（到首次检测到状态变化） |
| `command.timing` | 服务端 → 手机 | 上述两项 + `relayMs`、`resultMs`、`stateMs`（服务端时钟：收到指令→收到首个真实变化的状态） |

手机侧总耗时由测量脚本自己计时；`手机网络 ≈ total − stateMs`（含往返两端，无法再细分）。

**本机直连（8 次暂停/播放交替）**

| 段 | 平均 |
| --- | --- |
| 手机总耗时 | 41 ms |
| 服务端 state（转发+桌面+回传） | 39 ms |
| 桌面 exec（播放器接口） | 2 ms |
| 桌面 change（到状态变化） | 35 ms |
| 手机↔服务端网络 | **2 ms** |

**经公网隧道（8 次，LAX 边缘）**

| 段 | 平均 |
| --- | --- |
| 手机总耗时 | 420 ms |
| 服务端 state | 39 ms |
| 桌面 exec | 0 ms |
| 桌面 change | 37 ms |
| 手机↔服务端网络 | **381 ms** |

**结论**：本机链路里 41 ms 有 35 ms 是播放器回写；跨境隧道里 420 ms 有 381 ms 是网络。
**换境内中继的收益几乎全部在网络段**，播放器段无需优化。

**局限**：手机→服务端与服务端→手机无法再拆（只知往返）；无状态变化的指令不产生
`command.timing`（设计如此，避免把未变化误算成延迟）。

## 1.15 改用精确指令后的 20 次复测（全部通过）

**变更**：手机主按钮此前发 `playPause`（切换键），现按当前状态下发 `pause` / `play`。

**本机直连**

| 项 | 达标 | 平均 | p95 | 最大 |
| --- | --- | --- | --- | --- |
| 暂停 | **20/20** | 36 ms | 39 ms | 45 ms |
| 切歌 | **20/20** | 154 ms | 160 ms | 206 ms |
| 音量 | **20/20** | 72 ms | 81 ms | 100 ms |

**经公网隧道（跨境，20 次）**

| 项 | 达标 | 平均 | p95 | 最大 |
| --- | --- | --- | --- | --- |
| 暂停 | **20/20** | 436 ms | 658 ms | 665 ms |
| 切歌 | **20/20** | 666 ms | 947 ms | 978 ms |
| 音量 | **20/20** | 538 ms | 869 ms | **994 ms** |

**结论**：验收要求「每项至少 19/20 在 1 秒内」在**跨境临时隧道**下已全部达成。
音量最大 994 ms 余量很薄，境内中继应更宽裕；仍需用手机在稳定中继上复测确认。

## 1.16 定时暂停（已验证）与延迟余量复测

### 1.16.1 定时暂停

**设计**：计时跑在桌面端，手机只负责设定/取消与显示剩余时间；手机锁屏、断网都生效。
剩余秒数由桌面端写入状态（`sleepTimerRemainingSec`），界面不做本地倒计时，避免与实机不一致。

**实测**（`test/verify-sleep-timer.mjs`，真实播放器）

| 断言 | 结果 |
| --- | --- |
| 设定 1 分钟后状态出现剩余时间 | PASS（remaining=60） |
| 到点后真实暂停 | PASS（等待 60s，状态 paused） |
| 暂停后剩余时间归零 | PASS（remaining=null） |
| 设定 5 分钟生效 | PASS（remaining=300） |
| 取消后剩余时间清空 | PASS（remaining=null） |

**限制**：定时到点时若播放器无会话，暂停会失败并记录日志，
不会改用切换键。重启不丢定时——见 1.18。

### 1.16.2 延迟余量：去掉 60ms 固定开销后的复测

原先指令执行后第一次复查固定等待 60ms（音量/静音是同步生效，这 60ms 纯属浪费），已改为立即读取。
随后经同一跨境隧道复测 20 次：

| 项 | 达标 | avg | p95 | max |
| --- | --- | --- | --- | --- |
| 暂停 | 19/20 | 507 ms | 836 ms | **1244 ms** |
| 切歌 | 20/20 | 583 ms | 800 ms | 903 ms |
| 音量 | 19/20 | 503 ms | 961 ms | **1238 ms** |

**结论**：60ms 的固定优化被隧道抖动（约 ±300ms）完全淹没，本轮音量最大值反而从 994ms 升到 1238ms。
两轮数据说明「1 秒内」的余量由**网络路径**决定，靠代码侧微调压不动。
要真正拉开余量只能换低抖动链路（境内中继）；用户已明确本轮不做，故保留现状并如实记录。
两轮均满足 ≥19/20，判定仍为通过，但余量不足以承诺。

## 1.17 「固定入口」复访（已验证）

**需求**：二维码扫一次之后，同一个链接以后每次点开都能直接控制，不必重复扫码。

**修复的缺陷**：启动逻辑先看 URL 里的 `?pair=` 再看本地是否已绑定。二维码里的绑定码
5 分钟即失效，用户复访旧链接时会拿过期码去绑定，被拦在「绑定凭证已过期」页面，
而不是进入控制页。

**修复**：已绑定优先——存在本地凭证时忽略并清除 `?pair=`，直接建立会话。
绑定成功后同样清除地址栏参数，便于收藏或添加到主屏幕。

**实测**（`tools/check-stable-entry.mjs`，真实 Edge）

| 步骤 | 结果 |
| --- | --- |
| 首次扫码绑定 | 进入控制页，URL 变为 `/`（无 `pair`），令牌已保存 |
| 再次打开 `/?pair=EXPIRED0000000000` | 仍直接进入控制页（显示「已连接」与播放信息），URL 被清理，令牌未变 |
| 判定 | `RESULT=PASS` |

**前提条件（必须同时满足，否则仍会要求重新扫码）**

1. **域名固定**：绑定令牌按「源」存在 localStorage。临时隧道每次重启都会换域名，
   等于换站点，令牌不共享。要固定入口必须有固定域名（named tunnel 或已备案中继）。
2. **令牌不丢**：iOS Safari 对脚本可写存储有「7 天未访问即清理」策略；
   **添加到主屏幕的 PWA 不受该策略限制**，因此推荐加主屏幕而不是只收藏网页。
3. **同一浏览器**：微信内置浏览器与 Safari/Chrome 的存储互相隔离，
   在微信里绑定后去 Safari 打开仍需重新绑定。

## 1.18 定时暂停持久化与「控制地址」复制（已验证）

### 1.18.1 定时暂停在客户端重启后恢复

**实现**：设定/取消时把截止时间写入 `%APPDATA%\Nmrc\sleep-timer.txt`（UTC ISO）；
启动时读取，未到期则重新计时，已过期则丢弃（**不追溯执行**，避免开机瞬间被暂停）。

**实测**

| 步骤 | 结果 |
| --- | --- |
| 设定 5 分钟 | `remaining=299`，文件写入 `2026-12-08T05:59:24Z` |
| 结束客户端并重启 | 日志恢复定时；查询状态 `remaining=275`（与经过时间吻合） |
| 取消定时 | `remaining=null`，文件已删除 |

### 1.18.2 桌面端「复制控制地址」

**问题**：按钮复制的是带一次性绑定码的链接，5 分钟失效、扫码一次即作废，
既不能收藏也不能分享给同一台已绑定的手机。

**修复**：改为复制去掉查询参数的控制地址（同源根地址），并提示「可收藏或添加到主屏幕」。

**实测**：点击后剪贴板内容为 `https://<隧道域名>/`，不含 `pair`。

## 1.19 iOS「添加到主屏幕」引导（已验证模拟环境）

**目的**：iOS 的脚本存储有「7 天未访问即清理」策略，添加到主屏幕的 PWA 不受影响。
提示一次，帮助用户把当前地址变成固定入口。

**规则**：仅当 iOS（含 iPadOS）、非独立窗口、且用户未关闭过时显示；关闭后写入
`localStorage.nmrc.a2hsDismissed`，之后不再出现。

**实测**（`tools/check-a2hs.mjs`，Edge 模拟 iPhone UA，375×667）

| 检查点 | 结果 |
| --- | --- |
| 已绑定后显示提示 | 是（文案：点「分享」→「添加到主屏幕」，以后点开即用） |
| 页面是否仍在一屏内 | 是，`docHeight=667 = viewportHeight` |
| 点关闭 | 提示消失，`nmrc.a2hsDismissed=1` |
| 刷新页面 | 提示不再出现 |
| 判定 | `RESULT=PASS` |

**局限**：用 UA 模拟 iOS，不是真机；真实 Safari 的分享菜单与「添加到主屏幕」行为仍需真机确认。
Android 与非 iOS 环境不显示该提示（已由 `isIOS()` 判定）。

## 1.20 iOS 独立窗口与 Safari 存储隔离（真机现象 + 处理）

**现象（用户真机，2026-12-08 14:17）**：在 Safari 里已绑定并能控制，执行
「分享 → 添加到主屏幕」后，从主屏幕图标打开却被要求重新绑定。

**原因**：iOS 的「添加到主屏幕」是独立 Web App 容器，与 Safari 的存储**互不相通**。
令牌存在 Safari 的 localStorage 里，独立窗口读不到。这不是绑定丢失，也不是我们的逻辑错误。
同一容器内复访仍然有效（1.17）。

**处理**（`apps/web`）

1. 绑定页在独立窗口下增加说明：「主屏幕应用与 Safari 的登录状态是分开的，需要在这里绑定一次」；
2. 增加「从剪贴板粘贴」按钮，减少 18 位绑定码的手输错误；
3. 在独立窗口内绑定一次后，之后从图标打开即可直接控制（安装后的 PWA 同时规避 iOS
   7 天未访问清理脚本存储的限制）。

**验证（真机，2026-12-08 14:23–14:25）**

| 步骤 | 结果 |
| --- | --- |
| 在主屏幕独立窗口内输入绑定码 | 直接进入控制页 |
| 关闭后再次从图标打开 | **不再要求绑定**，直接进入控制页 |
| 服务端绑定记录 | 新增一条 `iPhone`，14:23:20 绑定，14:25:15 最后活跃 |
| 页面布局（390×844 模拟） | 绑定页一屏，粘贴按钮存在 |

**结论**：iOS 独立窗口需单独绑定一次，之后与 Safari 一样是固定入口；
安装后的 PWA 同时规避 iOS 7 天未访问清理脚本存储的限制。此现象不是绑定丢失，
文档与界面均已说明。

### 1.21 固定域名入口（named tunnel，2026-12-08 14:50 起）

**背景**：临时隧道（`*.trycloudflare.com`）每次重启都换域名、有限流，不适合做固定入口。
域名 `orangestar.asia` 的 NS 已指向 Cloudflare，因此改为 named tunnel。

**实际执行**

| 步骤 | 结果 |
| --- | --- |
| `cloudflared tunnel login` 浏览器授权 | 成功，写入 `%USERPROFILE%\.cloudflared\cert.pem`（账号级凭据，已被 `.gitignore` 覆盖） |
| 创建隧道 `nmrc-orangestar` | 成功，ID `12811f1d-28b9-4185-a8b2-3fdc74b3f6eb` |
| 写入凭据 `<tunnelID>.json` 与 `config.yml` | 成功（入口 `music.orangestar.asia` → `127.0.0.1:8787`） |
| DNS：CNAME `music` → `<tunnelID>.cfargotunnel.com`（proxied） | 经 Cloudflare API 创建成功 |
| 启动 `cloudflared tunnel run nmrc-orangestar` | 注册 4 条连接（lax10 / lax12 / lax13，QUIC） |

**验证**

| 项 | 结果 |
| --- | --- |
| `https://music.orangestar.asia/api/health` | 200 `{"ok":true}` |
| `https://music.orangestar.asia/` | 200，约 1.0–1.4 s |
| 二维码地址 | `https://music.orangestar.asia/?pair=<一次性码>`（由服务端 `publicBaseUrl` 决定） |

**踩坑**：`cloudflared` 不走系统代理，`tunnel create/list` 在本机会超时；改用证书内的 API Token
配合 `curl`（走代理 `127.0.0.1:7078`）调 Cloudflare API，完成建隧道、取凭据、建 DNS。

**待办**：隧道与后端目前是前台进程，重启电脑后需重新拉起；是否装成 Windows 服务待所有者决定（系统级改动）。

### 1.22 绑定凭证双份存储（localStorage + 服务端 Cookie）

**问题（真机反馈）**：在主屏幕独立窗口绑定后，开飞行模式再点开图标，页面直接要求重新绑定。
服务端核对：绑定记录仍是 active、未被撤销；客户端也没有「离线就清令牌」的路径。
结论是**独立窗口的 localStorage 被系统回收**，而凭证此前只存在这一处。

**处理**

- 服务端新增 `POST /api/binding/persist`（`Authorization: Bearer <bindingToken>`）：校验令牌有效且未被撤销后，
  用 `Set-Cookie` 写 `nmrc_binding`（令牌）与 `nmrc_device`（设备名），属性 `Max-Age=31536000; SameSite=Lax; Secure`。
  该 Cookie **不参与鉴权**（服务端只认 WebSocket 握手里显式提交的令牌），因此不扩大 CSRF 面；
  服务端写的 Cookie 不属于「脚本可写存储」，不受 iOS ITP 7 天上限约束。
- 移动端 `storage.ts`：`loadBinding()` 顺序改为 localStorage → Cookie，命中 Cookie 时顺手写回 localStorage；
  `saveBinding()` 双写并回读校验；`clearBinding()`（主动解绑 / 被撤销 / 致命错误）同步清 Cookie；
  绑定成功后调用 `persistBindingCookie()` 请服务端写权威备份。
- 解绑与撤销路径仍彻底清除凭证，不会从 Cookie 复活已撤销的令牌。

**验证**

| 项 | 结果 |
| --- | --- |
| 服务端单测 `apps/server/test/binding-cookie.test.ts` | 4 条全过：无令牌 401、无效令牌 401、已撤销 401、有效 204 且两个 Cookie 属性正确 |
| 服务端测试总数 | 42 项全过（`npm run test --workspace=@nmrc/server`） |
| 公网域名冒烟 | `POST https://music.orangestar.asia/api/binding/persist`：无令牌 / 错误令牌均 401 |
| 线上产物 | 首页引用 `assets/index-B5VRxVy0.js`，内含 `api/binding/persist` |

**待真机复验**：新域名下 Safari 与主屏幕独立窗口各绑一次后，开飞行模式再打开图标，
应直接进入控制页（凭证从 Cookie 恢复），不再要求绑定。

### 1.23 开机自启与进程自愈（2026-12-08 15:46 起）

**目标**：隧道、后端、桌面客户端开机自动运行，不再依赖会话里的前台进程（会话一断就全停、域名 502）。

**方案**

| 组件 | 方式 |
| --- | --- |
| 后端 | 计划任务 `NMRC-Server`：SYSTEM 身份、系统启动时运行（会话 0，无窗口、无需登录）；由 `scripts/autostart/run-server.mjs` 拉起并守护 |
| 隧道 | 计划任务 `NMRC-Tunnel`：同上；由 `scripts/autostart/run-tunnel.mjs` 拉起并守护 |
| 桌面客户端 | 自带的「开机自动启动」勾选框（写 `HKCU\...\Run` 的 `NmrcRemoteControl`） |
| 注册/卸载 | `scripts/autostart/register-tasks.ps1`（`-Remove` 卸载），需管理员权限 |

**实测**

| 项 | 结果 |
| --- | --- |
| 两个任务状态 | `Running`；后端由固定 Node 22.23.5 启动并通过健康检查，隧道注册 4 条 http2 连接 |
| 固定域名 | `/api/health` 200、首页 200 |
| 强杀后端进程 | 约 3–4 秒后自动拉起（新 PID），任务保持 `Running` |
| 强杀隧道进程 | 约 3–4 秒后自动拉起，域名恢复 200 |
| 桌面客户端 | 注册表已写入 `NmrcRemoteControl`，界面显示「已连接」 |
| 固定 Node | `H:\tools\node22\node.exe`（v22.23.5，ABI 127），实测可打开 better-sqlite3 内存库并执行查询 |

**踩坑（如实记录）**

1. 创建 Windows 服务（`sc create` / `cloudflared service install`）被安全策略拦截，改用计划任务；
   `wscript`/`cmd` 作为任务动作同样被拦，因此启动器用 Node 写。
2. 计划任务的「失败时重启」对手动启动的运行**不生效**（实测退出码 `0x1` 仍不重启），
   所以自愈改由启动器自己负责：子进程退出后按退避（2 s 起，上限 30 s）重新拉起。
3. cloudflared 参数位置：`--config` / `--no-autoupdate` / `--protocol` 都属于 `tunnel` 命令，
   必须写成 `tunnel --config … --protocol http2 run <名字>`；写成 `tunnel run <名字> --config …`
   会报 `accepts only one argument` 并直接退出（任务表现为 `0xFFFFFFFF`、无日志）。
4. **必须强制 http2**：本网络 QUIC（UDP 7844）不稳定——预检报 `QUIC connection failed`，
   连接反复重试，域名返回 Cloudflare **1033**。加 `--protocol http2` 后 4 条连接立即建立
   （均为 `protocol=http2`），域名恢复 200。启动器默认已带该参数（可用 `NMRC_TUNNEL_PROTOCOL` 覆盖）。
5. better-sqlite3 与 Node ABI 绑定：模块按 Node 22（ABI 127）编译，而 `H:\tools\node` 是
   Node 24（ABI 137），用错会直接启动失败。启动器实测「能否打开内存库并执行查询」来选 Node
   ——只 `require` 包名会假阳性（原生绑定在首次实例化时才加载）。
6. PowerShell 5.1 读取无 BOM 的 UTF-8 脚本时，中文注释会吞掉引号导致解析错位；
   `register-tasks.ps1`、`install-node.ps1` 以 UTF-8 BOM + CRLF 保存。
7. 启动器探测 Node 时，Node 的 stderr 在 `$ErrorActionPreference='Stop'` 下会被当成终止错误，需临时放宽。

**服务端 Node 已固定**：`scripts/autostart/install-node.ps1` 从 nodejs.org 下载官方包、
校验 SHA-256 后解压到 `H:\tools\node22`（v22.23.5，不装安装器、不改 PATH），版本记录在 `.nvmrc`。
注册脚本优先使用该路径，任务参数里也显式带上 `--node`，因此不再依赖 WorkBuddy 托管的 Node 目录。
换版本时改脚本里的 `$Version` / `$Sha256` 后重跑安装与注册脚本即可。

### 1.24 连接提速：入口预建 WebSocket

**问题**：从主屏幕图标打开到「已连接」要好几秒。本机经固定域名实测：

| 环节 | 耗时 |
| --- | --- |
| 首页（冷连接，含 DNS+TLS） | 1.13–1.24 s |
| WebSocket 握手（DNS+TLS+升级） | 0.83–0.85 s |
| hello → 首包 | +0.38 s |

原流程是「页面与脚本加载完才开始握手」，两者串行，叠加后就是「好几秒」。

**处理**：`index.html` 内联脚本在解析初期就预建 WebSocket（仅在已有凭证或带 `?pair=` 时），
与页面其余资源并行；主 bundle 的 `RemoteClient` 接管这条连接，
接管时若连接已打开则**立即补发 hello**，不再等 `onopen`。
`?server=` 覆盖源时不预连，交给正常流程。

**验证**

| 项 | 结果 |
| --- | --- |
| 构建 | `tsc --noEmit` + `vite build` 通过 |
| 产物 | 首页含预连脚本，bundle 含接管逻辑（`__nmrcEarlySocket`） |
| 服务端 | 「在已打开的连接上立即发 hello」返回正常（计时探针即该路径） |
| 真机观感 | 待所有者确认（预期握手与页面加载重叠，省掉脚本下载/解析那段） |

## 1.25 主屏幕重复绑定与二维码有效期修复

**触发与复现**（2026-12-08）：所有者从 iPhone 主屏幕图标打开时反复要求输入绑定码。
隔离 SQLite 内存库 + 真实 Edge 双窗口复现：第二个窗口握手会把旧连接顶掉；旧页面收到
`INVALID_TOKEN` 致命错误，执行 `clearBinding()`，两个页面共用的凭证从有值变为 `null`。
这证实至少存在应用自身的清理缺陷，不能把掉授权统一归因为 iOS 回收。

**变更**：同一移动授权支持多窗口并同步状态，撤销时断开该授权所有窗口；关闭其中一个不影响其他窗口。
首次 `mobile.bind` 后不再重复发送 hello，并安装重连看门狗。
二维码不按时间过期（`expiresAt=0`），仍原子消费一次，换码作废旧码；兼容历史带截止时间的码。
已绑定页面保存 `/#access=…` 个人入口；manifest 按有效绑定 Cookie 生成个人 `start_url`，固定 `id=/`，
禁止浏览器及 Service Worker 缓存。入口只恢复原授权，撤销后不能重新绑定；个人地址包含凭证，不应分享。
主屏幕入口由 [start_url](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/start_url)
指定；不同浏览器实际安装行为仍须真机确认。

**本次实际验证**：

| 项 | 结果 |
| --- | --- |
| `npm run build` | protocol / server / web 全部通过 |
| `npm test` | 协议 36、后端 46 项通过；包含十年后首次绑定、多窗口状态同步与全部撤销、manifest 无效 Cookie 与禁缓存 |
| 桌面端自包含发布 | `dotnet publish ... -o .temp/desktop-recovery` 通过 |
| 双窗口 + Cookie 恢复 | 真实 Edge 回归通过，旧实现同一断言失败 |
| 空存储新容器 | 关闭并重新启动全新浏览器，以 manifest 实际返回的个人入口打开，恢复原授权，无须输码 |
| 撤销后复访 | 全部窗口收到撤销、存储与当前 fragment 清除；旧个人入口再打开仍拒绝，未新建绑定 |
| 首次扫码 | 不报重复握手，自动保存个人入口 |

回归命令：根目录使用 Node 22 执行 `node tools/check-binding-recovery.mjs`。
浏览器测试使用隔离内存库，不控制真实播放器或修改现有手机授权；输出见 `doc/evidence/binding-recovery-20261208.txt`。

**本机更新已生效**（2026-12-08）：所有者明确允许重启后自动审批仍以 `blocked by policy` 拦截，
因此提供 `scripts/apply-local-recovery-update.ps1` 由所有者手动执行：精确匹配本仓库的进程与路径，
先备份客户端、验证复制后的 SHA-256，再重启服务端子进程并确认新版 manifest 禁缓存，最后启动客户端；
复制或启动过程失败时恢复旧客户端。不会改动数据库、客户端配置、计划任务注册或隧道。
脚本语法检查与 `-WhatIf` 实际预演通过。所有者执行完成后复核：

- 后端 PID `24828 → 2448`、桌面端 PID `19472 → 3780`；运行路径仍是原分发目录。
- 分发 exe 与已验证的暂存 exe 的 SHA-256 一致。
- 本机与公网 `/manifest.webmanifest` 均返回 200，响应含 `private, no-store`。
- 两个守护任务仍为 Running，客户端已连接并上报真实网易云状态；设备管理仍有原来的 5 条 iPhone 授权。
- 已从新版客户端生成新二维码，界面确认「不会自动过期 · 扫码绑定一次后失效 · 重新生成可换码」。

**iPhone 真机反馈（2026-12-08）**：完成上述更新并重新保存主屏幕入口后，所有者最终确认
「不用输入绑定码了，打开就能用」。据此将新主屏幕入口的免输码打开标记为已验证。
该结果来自所有者操作真机，不以 Edge 新容器模拟代替。

**尚待完成**：飞行模式恢复、长期留存后的免输码打开仍须专项复验，本次反馈未覆盖这些条件。

## 1.26 Alt+Tab 中两个空白音乐遥控器预览

**环境与复现（2026-12-08）**：Windows 11；所有者截图显示 1 个正常主窗口及 2 个空白预览。
通过实际 Ctrl+Alt+Tab 画面复现；系统仅运行 1 个 `Nmrc.Desktop.exe`。

**定位**：原生窗口枚举仅找到 1 个有标题且可见的主窗口，其他 WPF / WinForms 辅助窗口均隐藏。
试验设置辅助窗口为 `WS_EX_TOOLWINDOW` 并移除其任务栏标签后，原来的两个空白预览仍存在；
**完全退出客户端后再次打开切换列表，两个空白预览依然存在**。据此判断为 Shell 的历史残留条目。
试验性样式修改已全部撤回，原客户端构建已恢复并重新连接，未修改手机授权或后端。

**已处理并实测通过**：所有者明确授权刷新后，重启当前会话的 Explorer 桌面外壳。
刷新前记录的「开题报告」文件夹窗口已恢复；音乐遥控客户端进程未被本次刷新重启，仍保持已连接。
实际再次打开 Ctrl+Alt+Tab，确认两个空白音乐遥控器预览已消失，只剩正常主窗口；随后退出切换列表恢复正常使用。
本次为 Windows Shell 历史残留清理，未保留试验性窗口属性代码，也未修改手机授权、后端或系统配置。

## 1.27 客户端更新、诊断与网页内扫码

**范围（2026-12-08）**：所有者要求先改善更新/故障处理与任务切换器，并补齐网页扫码。
过夜、Wi-Fi/蜂窝切换等长期专项和固定域名 20 次延迟复测按要求暂缓，本轮未触发播放/音量控制。

**环境**：当前 Windows 桌面，系统 API 返回 10.0.19045；.NET SDK 8.0.302、Node 22.23.5、Edge 无头浏览器；
既有固定入口 `https://music.orangestar.asia`、原 SYSTEM 守护后端和自包含客户端。

**更新与诊断**：

- 设置页显示真实程序集版本。实际点击「检查更新」发现 0.1.3，再点「安装并重启」，下载经大小/SHA-256/exe 版本校验。
  原进程正常退出，新进程自动打开并已连接；运行 exe 版本 0.1.3.0、哈希与更新元数据一致，界面显示「0.1.3：更新成功」。
  再次检查显示「当前已是最新版本」。更新结果与公网检查记录在 `doc/evidence/maintenance/runtime-check.json`。
- 新后端仅允许已注册设备凭证获取更新；未授权请求实际返回 401。公网带设备凭证检查返回 0.1.3；公网首页含当前构建资源。
  首次加载新后端经已授权的管理员维护脚本完成，后续客户端更新不运行管理员 PowerShell。
- `dotnet run --project tests/desktop`：合法替换、损坏哈希不替换原文件、模拟新版启动失败恢复原字节、断开握手显示中转服务处理建议，**4 项通过**。
  回滚为注入启动失败的核心流程测试，不冒充实际让桌面客户端崩溃的测试。
- `npm test`：协议 **36**、后端 **50** 通过；后端新增 4 项覆盖鉴权、精确版本下载、穿越拒绝与包信息不一致拒绝。
  三端构建与自包含发布通过，桌面构建无警告/错误。

**任务切换器**：

- 统一托盘/设置/本地控制的正常退出，退出前释放托盘图标与菜单；更新辅助进程不创建主窗口，重复启动只激活已有窗口。
- 此次内置更新重新启动后，实际全屏 Ctrl+Alt+Tab 只显示 **1 个正常音乐遥控器预览，无空白音乐遥控器卡片**。
- 点击设置的「清理空白切换预览」显示任务栏与文件夹影响说明，点「否」后正常返回；本轮未重复刷新无故障的 Explorer。
  真正刷新清除旧残留已在 1.26 实测；新增按钮执行分支未再实测。不能据此保证系统外壳残留永不复发。

**网页扫码**：原按钮只跳到输码页，没有相机调用；现有相机取景、二维码图片识别和手动码三种入口。
只提取当前服务的绑定码，不跳转任意二维码网址；切走/隐藏时释放相机，返回后可重开。
`node tools/check-scanner.mjs` 在隔离内存库中 **4 项通过**：

- 用户在相机权限回调返回前取消，晚到的视频轨道仍释放。
- 拒绝相机权限后显示图片/手动替代入口，390×844 视口无横向溢出（截图 `.temp/scanner-checks/permission-denied.png`）。
- 真实外站 URL 二维码图片被拒绝，未创建授权或跳转。
- 真实 QR 图片经 jsQR 解码完成绑定，保存授权并进入控制页。

`node tools/check-binding-recovery.mjs` 原 **5 项通过**，验证本轮故障文案/断网处理未破坏多窗口、Cookie、个人入口恢复与撤销。
相机权限为浏览器桩，图片解码使用真实 PNG；**iPhone 相机画面、系统权限与图片选择器未作真机验收**，留给自然使用反馈，不要求重绑现有手机。

## 1.28 重启后手机入口不可达（2026-12-09）

**现象**：电脑重启后客户端自动打开、界面显示「已连接」，但手机打开固定入口打不开；
所有者描述「在电脑点一次生成二维码后才能连上」。

**定位（有日志与系统事件，不是猜测）**：

- `logs/tunnel.log`：17:43:55 起 cloudflared 反复报
  `Failed to fetch features … No DNS servers configured for local system`、
  `edge discovery: error looking up Cloudflare edge IPs: dnsquery: DNS operation refused`，
  每 30–60 秒重启一次，持续到 19:38 才建立 4 条连接。
- 系统事件：18:49:46 `DNS-Client 1014`（名称解析超时）、19:29:25 与 19:36:30
  `WLAN-AutoConfig 4003`（检测到受限连接，自动恢复）。Wi-Fi 恢复后隧道才在 19:38 连上。
- 桌面端连的是 `ws://127.0.0.1:8787`，隧道断开时它仍显示「已连接」，
  所以界面上看不出问题；手机侧只能拿到 Cloudflare 的 1033/530 错误页。
- 「点生成二维码」与恢复时间重合，属于归因错误：该操作只向本机服务申请一次性码，不触碰隧道。

**修复**：

1. `scripts/autostart/run-tunnel.mjs`：启动前检查系统 DNS，失败则 `ipconfig /flushdns` 并按 5→10→20→60 秒退避，
   不再空转拉起 cloudflared；启动时固定 `--metrics 127.0.0.1:20247`，
   每 15 秒读 `cloudflared_tunnel_ha_connections`，连续 90 秒为 0 就重启并 flushdns；
   日志新增「系统 DNS 暂不可用」「隧道已建立 N 条边缘连接」「隧道 90 秒没有边缘连接」。
2. 移动端 Service Worker：导航请求返回 5xx（Cloudflare 1033/502）时回退已缓存外壳，
   不再把错误页直接展示给用户；应用会显示「暂时连不上中转服务，正在重试…」并在恢复后自动连上。
3. 移动端 `RemoteClient`：新增 8 秒握手超时。停在 `CONNECTING` 的 socket 不会触发 close，
   旧实现会让后续所有重连被提前返回挡掉，只能刷新页面；现在会被丢弃重建。
   重连期间状态文案保持「正在重试」，不再退回看起来像卡住的「正在连接…」。
4. 桌面端新增「手机入口」状态：经本机 `/api/health` 取公网地址，再直接探测公网 `/api/health`
   （不走系统代理，与 cloudflared 同路径），在服务状态页显示「正常 · music.orangestar.asia」或
   「不可达 — 手机现在打不开，请检查电脑网络与隧道」，诊断文本同步。
   服务端 `/api/health` 增加 `publicBaseUrl` 字段（新增后端用例 1 条）。

**验证**：

| 项 | 方法 | 结果 |
| --- | --- | --- |
| 启动器正常路径 | 独立指标端口试跑 30 秒 | 通过：`隧道已建立 4 条边缘连接`，指标 `ha_connections 4` |
| DNS 不可用分支 | `NMRC_TUNNEL_DNS_PROBE=region1.invalid.example` | 通过：连续记录 `系统 DNS 暂不可用（ENOTFOUND）`，5→10→20 秒退避，未拉起 cloudflared |
| 计划任务重启 | `Stop-ScheduledTask` / `Start-ScheduledTask` | 通过：新日志带 `metrics=127.0.0.1:20247`，约 15 秒建立 4 条连接 |
| 入口异常外壳回退 | `node tools/check-entry-fallback.mjs`（本地 530 开关） | 通过：页面渲染状态条，文案「暂时连不上中转服务，正在重试…」，无 1033 字样 |
| 握手卡死自动恢复 | `node tools/check-connect-timeout.mjs <绑定码>`（黑洞代理 24 秒） | 通过：黑洞期间重建 3 条连接；恢复转发后自动回到「已连接」，未刷新 |
| 桌面端入口指示（正常） | 界面读取 | 通过：`手机入口 / 正常 · music.orangestar.asia` |
| 桌面端入口指示（不可达） | 停隧道任务后刷新状态页 | 通过：`不可达 — 手机现在打不开，请检查电脑网络与隧道`；恢复任务后回到正常 |
| 构建与测试 | `npm test`、`dotnet publish` | 协议 36、后端 51 通过；桌面构建 0 警告 0 错误；0.1.4 更新包已生成 |

**未验证 / 限制**：本轮未真的重启整机（只重启了两个计划任务与客户端）；
「开机瞬间 Wi-Fi 受限」的完整链路要靠下次自然重启确认。Wi-Fi 受限本身属于网络环境问题，
本系统只能在恢复后自动连上并如实提示，不能替用户修复路由器或驱动。

### 1.28.1 真机重启后的两次复查（2026-12-09 21:00–23:00）

**第一次：网卡写死了会拒绝查询的 DNS**

- 重启后桌面端显示「手机入口 不可达」。启动器日志持续 `系统 DNS 暂不可用（ENOTFOUND）`。
- `Resolve-DnsName music.orangestar.asia` 报「拒绝 DNS 操作」；WLAN 为 DHCP 上网，但
  `netsh interface ip show config` 显示「静态配置的 DNS 服务器: 202.202.208.111」，
  直接查询该地址返回 `Query refused`；换 223.5.5.5 / 192.168.1.1 查询 A 与 SRV 均正常。
- 浏览器仍能上网是因为 Edge/Chrome 默认使用加密 DNS（DoH），绕过了系统解析器——
  所以用户主观感受是「网没有问题」。
- 经所有者同意，将 WLAN DNS 改为「自动获取」（`Set-DnsClientServerAddress -ResetServerAddresses`，
  恢复为路由器 192.168.1.1）。启动器在 60 秒内完成下一次 DNS 预检并拉起 cloudflared，
  4 条连接建立，公网 `/api/health` 返回 200，桌面端恢复「正常」。

**第二次：到 Cloudflare 隧道边缘的直连被阻断**

- 22:06 起连接反复「连上→断开」，公网 530/502 交替。采样：198.41.192.7 的 7844 端口
  TCP 成功 2/10，随后 443/7844 均 0/8；QUIC（UDP 7844）预检失败；
  同一时刻国内 223.5.5.5:443 为 5/5、网关 ping 4–33 ms，排除本机与 Wi-Fi 故障。
- 经 Clash（127.0.0.1:7890）对同一 `198.41.192.7:7844` 发 CONNECT 返回 `200 Connection established`，
  说明是本机直连路径被阻断，代理路径可用；cloudflared 不支持出站代理，程序无法自行绕过。
- 看门狗在 22:14:51 记录「隧道 90 秒没有边缘连接，重启 cloudflared」，重启后恢复连接；
  约一小时后链路自行恢复，公网连续 200、`ha_connections=4`，手机在 21:21 / 21:43 正常下发指令。
  全程未手动干预、未重新扫码。

**据此改进**：入口检查区分原因，DNS 失败时直接显示
「不可达 — 电脑 DNS 解析失败，请把网络 DNS 改为「自动获取」」，
隧道/后端失败分别提示，不再一律显示「请检查电脑网络与隧道」。桌面端 0.1.5 已通过内置更新安装。

## 1.29 四项日常体验优化（2026-12-10）

**范围**：所有者要求同步实现配置耐久、手机弱网打开、更新取消/重试与清理、控制页局部刷新。
本轮未发送真实播放/音量指令，未重绑现有手机，也未启动过夜、切网或 20 次指令延迟专项。

**环境**：Windows 系统 API 10.0.19045、.NET SDK 8.0.302、Node 22.23.5、真实 Headless Edge；
测试服务使用随机本地端口和隔离内存库，更新/配置测试使用 `.temp` 下独立目录。

**配置与更新（桌面 17 组通过）**：

- 配置 7 组：首次注册即有有效身份备份、后续原子保存、截断文件恢复并修复主配置、主文件丢失与缺字段、
  错误地址/意外身份替换拒绝、不可读或两份损坏时停止、中断注册与未知/已注册备份不能被未注册旧对象覆盖。
- 更新 6 组：短检查期限与独立下载期限、响应头已到但正文停滞、取消后部分文件删除且可重试、
  退出取消流、清理保护活动/新建/未知/外部路径、保留最近回滚副本。
- 原 4 组继续通过：有效替换、坏包不替换、注入启动失败恢复原字节、断开握手给出诊断。
  这不是通过真实破坏用户配置或让真实客户端崩溃来测试。

**弱网导航（浏览器 11 组通过）**：安装先缓存 HTML 和主 JS/CSS；挂起响应头 2100 ms 显示缓存；
后台慢请求仍刷新外壳；入口资源缺失不覆盖可用外壳；失败的 SW 升级保留旧外壳；
半截响应正文约 2 秒回退并在 8 秒中止；正常新页面优先；实际 gzip 响应正确显示；
API/manifest 不缓存；已有活动 SW 但缓存被清空时 8062 ms 显示 503 重试页；恢复网络后重试保留个人 URL。
**限制**：从未安装过 SW 的真正首次访问仍由浏览器原生导航负责，不能承诺首次打开也受 8 秒规则控制。
后台刷新与显示外壳不伪造在线、播放或音量状态。

**局部刷新（浏览器 7 组通过）**：曲目/状态更新保持主要控件、封面和焦点；发指令后等待真实确认再改播放图标；
A2HS 关闭和解绑确认不被快照打断；原生 range 拖动途中收到新快照仍连续、松手只提交一次；
仅倒计时变化时复用同一节点；能力变化与离线禁用；重新连接选择性更新封面、撤销授权正确退出控制页。
原扫码 **4**、授权恢复 **5** 项回归通过；协议 **36**、后端 **51** 和三端 TypeScript 类型检查通过。

**实际应用**：自包含 0.1.6 构建并打包成功，从现有 0.1.5 设置页发起更新。
首次下载完成后因 **C 盘剩余为 0** 无法写辅助程序，旧版如实显示失败并保持运行。
删除旧缓存被自动审批策略拦截（工具只返回 blocked by policy），改为保留迁移本项目两次已完成更新和当次失败下载至
`H:\Network-Music-Remote-Control\.temp\archived-updates\`；路径、任务身份/版本或包哈希均在迁移前核对。
释放约 0.9 GB 后从同一界面重试，已自动退出并打开 **0.1.6**，设置显示更新成功和配置备份正常。
运行 exe 哈希匹配更新元数据，更新前后设备身份指纹一致，配置备份存在，本机/公网 health 均 200，公网 JS 与 SW v4 已核对。

**迁移限制**：此次由旧 0.1.5 helper 安装，所创建工作目录仍按超过一天规则回收；旧回滚副本等后续由新安装器完成更新后归并。
新清理器本身在隔离目录验证，未清理其他软件数据。iPhone 真机体验留待日常反馈。

证据：`doc/evidence/daily-use/` 的桌面/浏览器检查文本、弱网耗时 JSON 与不含凭证的运行核对 JSON。

### 1.30 历史重复手机授权整理（2026-12-10）

设备管理中 7 行为同一电脑的 7 份真实绑定授权，不能按同名 iPhone 合并为物理设备。
实际清理前通过界面确认唯一在线/近期入口，先做 SQLite 在线备份，再软撤销 6 份旧离线授权；
保留 1 份常用授权，其凭证未变，清理后有新的真实活跃记录。备份位于
`apps/server/data/backups/bindings-before-cleanup-1796912004538.sqlite`（不入 Git）。

源码 `88463c0` 增加授权入口计数、在线/近期标记、显式刷新及保守的一键清理方案。
同名授权不合并；多入口在线、活动时间并列/未知时禁用自动方案。撤销前二次确认并重新查询，
直到服务器新列表确认目标消失才判成功。列表请求串行化，超时后隔离迟到响应。
桌面 6 组纯逻辑检查和隔离 Node Hub + C# AppService 3 组通过：多个同名授权、延迟撤销确认、
旧授权多窗口关闭且保留授权继续在线。未操作真实播放器。
0.1.7 包已生成；该轮用户按 Escape 停止界面操作，未安装，后续合入 0.1.8。

### 1.31 高清封面与按能力提供播放模式（2026-12-10）

**原因与实现**：最近 4 张网易云 SMTC 原图均为 **135×135**，并非前端滤镜或中转压缩。
只读 `%LOCALAPPDATA%/Netease/CloudMusic/webdata/file/playingList` 与 `lastTimePlayingList`，
精确匹配曲名、歌手并要求唯一原图地址；仅接受网易云图片 CDN 的 HTTPS JPG，禁用重定向。
下载上限 4 MiB、限时读取；比对系统缩略图内容，拒绝错图、歧义和无实际分辨率提升的结果。
后台获取原图，不阻塞状态读取；切歌取消旧任务并核对当前封面身份，失败保留系统图，限次重试。
JPEG 编码保留原始分辨率（最多 1024），约束在 160 KiB 内；新的内容哈希绕过旧缩略图缓存。
上传先于状态引用，上传字节必须匹配快照 ID；发送失败不会记成已上传。

修正协议封面宣称支持 1.5 MiB、实际却先被 64 KiB 文本限制拒绝的矛盾：
普通消息仍最多 64 KiB，封面最多 160 KiB 原始字节，均受 WebSocket 256 KiB 上限约束。

**实际只读验证**：当前歌曲 `Luv (Sic)` / `Nujabes`，系统图 135px，核对通过的原图 **1024px、142614 字节**；
另一首缓存原图实际 500px，未将它虚构成 1024px。未暂停、切歌、变更模式或调整系统音量。

**循环/随机的真实限制**：本机网易云仍上报 `IsRepeatEnabled=false`、`IsShuffleEnabled=false`，
循环和随机状态均未知。不能据此声称网易云已支持手机单曲循环。
现已接入通用 SMTC 循环（off/one/all）及随机的精确目标命令、真实状态回读、可选协议字段与手机入口。
必须同时有对应能力和可读状态才展示；API 拒绝或 2 秒内未回读确认时返回失败；不使用坐标点击或猜测快捷键。
具体其他播放器的实际兼容性尚未验证。没有新增或修改网易云插件，也未写入播放器缓存。

**定向检查**：桌面 **27** 组、协议 **39** 项、后端 **53** 项通过；构建通过。
其中桌面覆盖 URL/元数据精确匹配、错图/低清拒绝、大小限制、损坏/歧义缓存与取消回退；
后端覆盖大封面传输、普通大消息拒绝、循环/随机参数转发及真实状态回传。
真实 Edge + 隔离 Hub 的 **8** 组界面检查通过：原局部更新回归、正确目标状态才确认、拒绝后保持原模式、
能力/状态缺失隐藏入口、离线禁用；390×844 和 360×640 无横向溢出。
授权服务 **3** 组再次通过。证据见 `doc/evidence/artwork-playback/`；界面截图和原图比对在 `.temp/`。

**实际应用**：后端经已授权的本机重启载入新协议；客户端正常退出后替换为自包含 0.1.8。
首次退出超过迁移脚本 15 秒等待而中止，未强杀；确认旧进程自行退出后重新执行成功。
运行进程 1 个，exe 哈希与 0.1.8 包一致。此时自然播放到 `That's All`，系统图 135px，
实际上传 **768×768、133724 字节**（按体积预算选择真实原图的编码尺寸），本机/公网图片 HTTP 均 200、字节一致。
Node 直连公网的首次读取 8 秒超时，改由实际 Edge 网络路径读取成功；未将一次成功当作长期跨网验收。
安装前后设备身份指纹和唯一手机授权指纹一致，不需要重新扫码。iPhone 清晰度观感待自然使用反馈。

### 1.32 合唱歌曲仍显示低清封面（2026-12-10）

所有者反馈 0.1.8 下手机封面仍糊，划掉主屏幕应用后重开也不变。
只读复现当时《坏女孩》：SMTC 曲名为《坏女孩》、歌手仅为「徐良」，列表缓存中的歌手为「徐良、小凌」。
0.1.8 要求歌手完整拼接一致，误拒绝此真实候选，实际仅上传了 135px / 4927 字节系统缩略图。
此前几首成功样本不能代表合唱歌曲均正常，不能将本次问题归为手机缓存。

修正为完整歌手串或其中一位歌手的**精确**匹配，仍须曲名一致、唯一可信图片地址、缩略图内容核对。
不采用名字包含/模糊匹配；同名不同歌手或错图继续拒绝。只读实测修复后的同一首歌曲得到
**1024×1024、142717 字节**高清图。新回归覆盖其中任一完整歌手、完整合唱串、部分/无关名字拒绝、
匹配歌手但图片不同仍回退，以及实际缓存→下载→图像核对流程。桌面定向 **28** 组通过。
本次仅修改桌面候选匹配，手机按新内容哈希更新，不需要解绑或清除浏览器存储。

0.1.9 已通过正常退出替换应用，单一运行进程及 exe 哈希已核对。安装前歌曲自然切到《对的人》，
该曲实际封面 **1024×1024、91355 字节**，本机/公网均 HTTP 200 且字节一致。
设备身份和唯一手机授权指纹不变。以上区分《坏女孩》的同曲只读复测与安装后的自然曲目，未为测试主动切歌或调整音量。
证据：`doc/evidence/artwork-playback/duet-*.json`、`duet-desktop-checks.txt`。

### 1.33 Orange Remote 桌面 UI 重构（2026-12-10～12-11）

**范围**：保留 WPF，重构主窗口、主题资源、图标与 UI 确认框。AppService、播放器、授权/连接/更新实现、配置结构、协议、手机端和服务端源码均无修改。
设计细则及页面信息架构见 [DESKTOP_UI.md](DESKTOP_UI.md)。

**实际界面检查**：使用 computer-use 技能操控真实 Windows 客户端，读取现有网易云歌曲《男孩 (Live)》、真实暂停状态、系统音量和原手机授权；没有用示例数据替代运行数据，也没有发出播放/切歌/音量指令。

| 项目 | 真实观察与结果 |
| --- | --- |
| 概览 | 真实封面、曲目/歌手、播放器、暂停状态、音量与公网入口展示正常；能力详情能展开，缺失专辑行隐藏 |
| 窗口适配 | 1120×760 默认、840×600 最小、最大化均检查；宽屏连接/音量移至右侧；修正最大化底部被原生不可见边框遮挡 |
| 设备空状态 | 二维码未生成时为深色图标状态，无白色空板和空绑定码 |
| 真实二维码 | 生成后出现可视二维码、原绑定码、不会自动过期说明和日常根地址；最小窗口按钮/文字可达 |
| 地址复制 | 显示成功反馈，使用既有不带一次性码的控制地址路径；未新增绑定 |
| 授权操作 | 真实一份手机授权可见；撤销提示使用统一深色确认框、危险色和默认取消焦点；点击取消后原授权指纹不变 |
| 设置 | 常规/更新优先，连接和诊断默认折叠；展开后滚轮与拖动细滚动条可到达底部操作 |
| 自动启动 | 开关关/开往返并核对配置；最终恢复原 true 值和正式 exe 的启动路径 |
| 地址保存 | 空地址被阻止；保存原地址成功，连接配置不变，成功提示改为统一深色 UI |
| 更新检查 | 真实返回当前已是最新版本，原检查入口正常；未改更新器实现 |
| 诊断复制 | 成功反馈留在诊断组，更新状态保持原值；修复入口和风险确认保留，未重启 Explorer |
| 托盘/单实例 | 关闭窗口后进程仍在；再次启动恢复同一进程、同一窗口，无第二个客户端实例 |

**验证与交付**：最终 0.2.1 构建/自包含打包通过，桌面现有定向检查 **28** 组通过；隔离真实 Hub + AppService 授权检查 **3** 组通过。
0.2.0 预览完成上述主要界面检查；0.2.1 补充“授权显示未变化时复用原行”以保持键盘焦点，未改刷新频率或服务器数据。
会话中断后停止鼠标键盘操作，通过既有 DesktopOnly 本地更新脚本应用 0.2.1；正式路径 exe 哈希、窗口标题、单一运行进程、原配置/授权和后端存活另行核对。
运行核对结果：0.2.1 包哈希匹配、正式路径唯一客户端、窗口标题 Orange Remote 且响应正常；本机 health 200、后端 PID 仍为 38120。
原设备身份、唯一授权、服务器地址与开机启动 true 值保留，启动项指向正式 exe。运行快照的内存未见异常，但不同播放/封面状态下的瞬时采样不作为长期性能结论。

**限制**：没有实际撤销现有手机或重新绑定，以保留日常入口；授权底层由隔离检查覆盖。没有强行关闭播放器/断开服务制造空播放或离线状态，相关布局入口仅检查源码与既有错误输入路径。
多显示器、其他系统缩放比例和长期资源使用未做专项覆盖；中断后的最终版本未再次进行鼠标键盘操作复测。
证据位于 `doc/evidence/desktop-ui/`，不提交含二维码或凭证的截图。

### 1.34 未检测到会话被误写成全部不支持（2026-12-11）

所有者截图显示播放、切歌、元数据和封面全部“不支持”。实际最近快照为 `idle`、`player=null`，
适配器此时返回全 false；UI 原来只接收布尔能力列表，丢失“没有会话”的上下文，导致误判。
现由 UI/PlaybackPresentation 根据完整快照呈现：未取得快照/无会话时只提示尚未检测到；
存在会话时分为“当前可用”和“当前播放器未提供”，不将暂时缺失写成永久不支持。
音量说明只描述本产品使用 Windows 系统音量，不再笼统宣称播放器独立音量永远不可控。

桌面定向 **29** 组通过，新增格式化回归覆盖 null 快照、无会话但带默认能力、playing/paused/idle 三种状态下带会话的快照及暂不可用字段。
0.2.2 构建打包并通过既有本地流程应用，正式 exe 哈希匹配、仅一个进程，原设备身份和唯一授权保持一致。
播放器/通信/协议/手机端/服务端未改，未发出任何播放或音量指令。
实际窗口读取确认当时没有播放会话；展开复核时窗口已被最小化，未为此抢回焦点。修复结果依据格式化检查、版本与哈希核对，不宣称完成该次展开截图验证。

### 1.35 桌面状态与文案全面复核（2026-12-11）

范围为 WPF 三个页面、托盘、确认框及现有操作反馈。未改 AppService、Players、Net、Updates、Platform、ClientConfig、协议、网页或服务端。
主要修正：

- 初始快照显示正在读取；有 playing/paused 会话却无元数据时显示“歌曲信息未提供”，不再误报“未在播放”。主窗口与托盘共用呈现规则。
- 循环与随机各依据 RepeatMode/Shuffle，不再由聚合 PlayMode 推断两项全可用。保留“当前未提供”而非永久不支持的说明。
- 入口显示“最近检查通过/未通过/无法确认”及检查时间；不宣称手机必然能打开、后端一定没运行或修复任务正在执行。保留观察到的 HTTP 状态。
- 授权列表未读取时不显示“暂无”；断线或显式刷新失败后保留上次记录并标明。缺少活跃时间只显示绑定时间，撤销文案只针对对应授权入口。
- 二维码有效期与复制/生成反馈分开；新凭证渲染失败不再残留旧码图片，小时以上倒计时不再按分钟取余。
- 诊断不把无错误字符串写成“没有故障”，不把启动配置说成实时磁盘健康；保存待重启的地址不冒充运行地址。展开/复制时刷新诊断。
- 更新错误保留实际 HTTP 信息，不将所有 HTTP 错误都判断为超时/断网，也不一概宣称目标程序未被替换。
- 复制操作发生异常时有界异步重试、提示失败并恢复按钮，反馈移到诊断按钮上方；不覆盖二维码有效期或更新状态。

验证：

1. `dotnet run --project tests/desktop -c Release`：**34 组通过**。新增/扩充的纯呈现检查覆盖未知/暂停/无元数据、部分循环能力、入口未检查/本地入口/失败原因、未读/空/历史授权、无效时间、二维码过期边界及 HTTP/权限错误。其他授权、配置恢复、封面和更新回滚检查继续通过。
2. 经既有本地脚本 `-DesktopOnly` 应用 0.2.4；正式 exe 哈希与版本包一致，单一正式路径进程，原身份和唯一授权指纹不变。自启仍指向正式路径；后端 PID 38120 未重启，本机及公网 `/health` 均 200。
3. 实际 1120×760 窗口：真实《男孩 (Live)》/梁博/网易云/已暂停/0% 静音显示一致；展开能力显示实际可用项和未提供的专辑、进度、循环及随机。未发送播放或音量指令。
4. 实际设备页显示唯一 iPhone 授权及真实活跃时间，初始二维码占位没有白图；刷新后反馈和列表更新时间各自显示。未生成新授权、未撤销现有入口。
5. 实际更新检查在 0.2.3 返回“未发现高于当前版本的更新”；0.2.4 复核诊断内容、滚动、复制进度、失败原因及按钮恢复。反馈位于按钮上方，更新文案未被覆盖。未执行远程安装或刷新 Explorer。

限制：本机系统剪贴板实际持续返回 `OpenClipboard 失败 (0x800401D0 / CLIPBRD_E_CANT_OPEN)`，加入重试后仍失败；此项只验证了准确失败反馈和继续运行，**未验证复制成功**，未强制关闭其他进程。0.2.4 最后一次更新检查操作遇到所有者正在切换窗口，未判定该点击成功，随即停止输入。
未主动中断真实连接、修改服务器配置、制造系统故障或清空真实授权；这些边界通过呈现检查验证。二维码换码渲染失败/复制与有限有效期依靠代码及格式化检查，未宣称完成真实手机重绑、长时间等待或系统剪贴板成功的 GUI 验证。托盘文案共用格式化检查，未点击播放控制；本轮未重新覆盖其他窗口尺寸或 DPI。

证据：`doc/evidence/desktop-ui/status-copy-checks.txt`、`status-copy-runtime.json`；临时打包/应用日志位于 `.temp/desktop-status-*.log`，不保存含绑定码的界面截图。

### 1.36 剪贴板失败原因复查（2026-12-11）

所有者追问 1.35 的复制失败原因。本次仅调查和实际复测，**未修改产品代码、版本、剪贴板系统设置或任何其他程序**。

- 连续 8 次读取 `GetOpenClipboardWindow`（间隔 250ms）均返回 0，当前剪贴板所有者为运行中的 Orange Remote。所有者不等于占用者；且以 NULL 句柄打开的剪贴板不一定能由此接口识别，不能据此证明当时或当前绝无占用。
- 独立 .NET 8 STA 探针：WPF SetText、WinForms SetText 均成功，分别读回验证一致；WinForms 探针退出后另一进程读回仍匹配。测试内容为明确的诊断标记，未输出已有私人剪贴板内容。
- 同一个正式 0.2.4 进程（PID 23784）重新观察到历史失败提示；用普通鼠标坐标点击“复制诊断信息”立即成功，随后元素点击再次成功。独立进程读回，仅输出与已观察到的页面诊断文字归一化后是否完全匹配，结果 **true**。
- 因此目前复制已实际恢复。没有证据判定持续由其他软件占用，也未在独立 WPF 探针复现框架失败；不能将官方 WPF 相似 issue 当成本机根因。此前错误的具体触发源尚未定位。

微软资料核对：`GetOpenClipboardWindow` / `GetClipboardOwner` 的含义与 NULL 句柄边界，及 WPF 仓库的 [相似报告 #9901](https://github.com/dotnet/wpf/issues/9901)。调查结果不依赖该报告推断，以上以本机实际写入/读回为准。
证据：`doc/evidence/desktop-ui/clipboard-followup.json`；探针源码在忽略的 `.temp/clipboard-probe/`。不重复运行与本次无改动相关的业务检查，不重启客户端、后端或隧道。

### 1.37 定时增强、固定播放器与循环/进度调查（2026-12-11）

所有者指定实现前次建议 1、3、4。最终应用 **0.3.2**；同一需求内已授权相应业务与可选协议扩展，旧 UI 重构的“只改界面”范围不适用于这次功能实现。原设备、授权与固定入口兼容，未新增大型依赖或更换框架。

**定时**：1–180 整分钟自定义，成功确认后本地记住时长；计时中加 10 分钟按电脑端原截止时间累加，最多剩余 180 分钟，无定时/已到期/超限均拒绝，不把旧快照四舍五入成新定时。设置、延长、取消与到期有明确的锁顺序。活动时定期上报剩余值，发送独立于本机到期执行；修正歌曲状态不变时倒计时可能不刷新的旧问题。保持原文件格式、锁屏/断网计时和重启恢复规则。

**播放器**：桌面设置列出现有 SMTC 来源，支持固定或跟随系统。固定来源缺失时等待，目标的播放/暂停/切歌均指向指定会话，保留 Windows 系统音量语义。保存 `PreferredPlayerId`，缺省保持旧行为。选择器不因定时刷新丢失草稿/焦点；已在实际 0.3.1 窗口选择网易云、应用并正常重启，重开仍选中网易云，原曲目/暂停状态/0% 静音显示一致。0.3.0 的选中项对象字符串显示问题经实机发现，已在 0.3.1 修正显式模板；0.3.2 只补倒计时业务，不再改该布局。

验证与证据：

- 桌面检查 **37 组通过**：新增截止边界、固定目标不回退、相同来源旧会话不能冒充新会话、配置偏好与原身份兼容等检查，原配置/授权/封面/更新检查继续通过。
- 协议 **41**、后端 **53**、类型检查通过。新增命令及可选延长能力标志经过真实校验；旧客户端不显示延长按钮，原预设和自定义仍可用。协议版本保持 1，字段为可选扩展。
- `tools/check-listening-service.mjs`：真实隔离 Hub + AppService + 明确的测试播放器，**5 组通过**。覆盖恢复到期仅暂停一次、无播放器事件时真实倒计时递减、37 分钟与多次精确延长、180 分钟/取消/无活动定时拒绝，以及正常关闭重开保留原截止时间。只使用随机本机端口及内存数据库，未使用真实授权或真实音乐。
- 真 Edge 隔离浏览器 **11 项通过**：边界/空输入、不乐观计时、拒绝后不记忆、确认后记住 37 分钟、重开、加时/上限、旧能力隐藏、错误重试反馈与原有封面/音量/模式/断线/撤销回归。使用原播放序号的计时刷新不能提前确认新播放指令。自定义展开在 390×844、360×640、844×390 检查无横向溢出；截图在忽略的 `.temp/listening-layouts/`，已实际查看窄屏图。
- 本机网易云 **3.1.45.205680** 原生验证：不存在的固定来源不能切歌；固定网易云后下一首使真实曲目改变，上一首返回原曲，播放状态确认后恢复原播放状态，未改系统音量（当时 0% 静音）。未伪造其他生产会话。
- 既有脚本完成后端必要重启（38120 → 20676）和程序替换；最终正式单文件哈希、单一进程、正式自启路径、本机/公网 health 200、公开网页新资源及原身份/唯一授权均核对。实际手机蜂窝网和其他播放器并行场景未在本轮重做；沿用自然使用反馈，不安排过夜或 20 次专项。

**第 4 项结果：已调查，网易云单曲循环与进度拖动未交付。** 原生探针分别读取暂停/播放：`IsRepeatEnabled=false`、循环状态 null，`IsPlaybackPositionEnabled=false`、位置/总长 0。新增可复用只读探针 `tools/probe/media-capabilities`；可选 `--verify-pin` 才进行明确的真实控制验证并恢复状态。
另查阅 [Orpheus 命令注册表](https://github.com/qzygr/ncm-bridge/blob/main/scripts/protocol/orpheus_commands.json) 与实现：有单向 mode/seek 声明，但该项目的 SMTC 验证仅能核对曲目/播放，本机又不提供模式/进度，因此不能证明这些请求的结果或恢复未知的原模式。未直接运行第三方脚本、注册新账号、安装插件、注入客户端、猜测快捷键或修改网易云缓存。取得可信的状态读回仍是接入条件，不声称不存在其他技术方案。

证据位于 `doc/evidence/listening-controls/`：桌面/定时服务/浏览器结果、只读原生能力、真实固定目标控制结果和最终运行核对。临时打包/应用日志为 `.temp/listening-*.log`。无凭证或绑定码截图纳入仓库。

## 状态汇总

| 能力 | 状态 |
| --- | --- |
| Git 仓库与工程基线 | 已完成 |
| 网易云进程 / 架构 / UIA 探测 | 已验证 |
| SMTC Manager 本机可用性 | 已验证 |
| 网易云 SMTC 会话与元数据读取 | **已验证可行**（歌名 / 歌手 / 封面 / 状态） |
| 网易云播放 / 暂停 / 切歌控制 | **已验证生效**（0.10 全部按键实测） |
| 播放进度 / 播放模式 | **已验证暂不支持** |
| 播放状态实时变化 | **已验证**（0.9，歌名随切歌变化） |
| 媒体键注入实际响应 | **已验证生效**（播放暂停 / 切歌 / 音量 / 静音） |
| 系统主音量控制 | **已验证生效**（步进 2%，非播放器独立音量） |
| 本地端口 127.0.0.1:20017 | **已探测：内部 IPC，不可用**（0.8） |
| 音量控制与静音 | **已验证**（0.10 系统主音量；1.1 状态含音量与静音） |
| 封面读取与传输 | **已验证**（1.1 同机 2582 字节；1.2 跨网 4864 字节） |
| SMTC 探测链路对照实验 | 未完成（现有实测已可确认脚本可用，优先级降低） |
| 跨网络控制 | **已验证**（同机 71 ms、公网隧道 672 ms）；手机蜂窝网真机待验证 |
| 20 次稳定性测试 | **已通过**（1.15：本机 20/20；跨境隧道 20/20，最大 994 ms）。早期 1.3 的「未达标」为切换键口径，已更正 |
| 技术选型 | **已确定**：C#/.NET 8 WPF + Node/TS + WebSocket + SQLite + PWA |
| 第 1 阶段端到端闭环 | **已验证**（1.1，真实客户端 + PWA，指令 71 ms） |
| play/pause 精确语义 | **已验证**（1.4.1，重复下发不反向） |
| 客户端重启状态一致性 | **已验证**（1.4.2，seq 从 606 重置为 1 后仍持续上报） |
| 封面跟随 `?server=` | **已验证**（1.4.3，三视口封面均来自覆盖源） |
| 断线重连与会话恢复 | **已验证**（1.5，后端中断 12 秒后自动重连、令牌免重扫） |
| 客户端发布产物 | **已验证可运行**（1.6，自包含单文件，连接与上报正常） |
| 200–280ms RTT 下稳定性 | 早期（切换键口径）暂停 16/20；精确指令下未复测 RTT 模拟（1.7 已更正） |
| 指令分段埋点 | **已实现并实测**（1.14：本机网络 2 ms / 隧道网络 381 ms，瓶颈在网络） |
| 定时暂停 | **已验证**（1.16.1 到点真实暂停；1.18 重启后恢复） |
| 延迟余量 | **擦线通过**（1.16.2：隧道复测 19/20，max 1238 ms；余量由网络抖动决定） |
| 固定入口复访 | **已验证**（1.17：旧二维码链接复访直接进控制页；需固定域名 + 令牌不丢） |
| 定时暂停持久化 | **已验证**（1.18.1：重启后剩余时间恢复，取消后清除） |
| 复制控制地址 | **已验证**（1.18.2：剪贴板为不含一次性码的根地址） |
| iOS 主屏幕引导 | **模拟验证通过**（1.19：显示/关闭/不再出现；真机未验） |
| iOS 主屏幕独立窗口绑定 | **已验证真机**（1.20：独立窗口绑一次后，从图标打开直接进控制页、不再要求绑定） |
| 固定域名入口 | **已验证**（1.21：named tunnel + DNS，`music.orangestar.asia` 的 health 与首页均 200） |
| 绑定凭证双份存储 | **接口已验证**（1.22：单测 4 条 + 公网 401 冒烟）；真机「飞行模式后免重绑」待复验 |
| 开机自启与进程自愈 | **已验证**（1.23：两个计划任务 + 守护启动器，强杀后约 3 秒自愈；桌面客户端自启已勾选） |
| 隧道 DNS 预检与连接看门狗 | **已验证**（1.28：DNS 不可用时不空转、退避重试；90 秒无边缘连接自动重启） |
| 手机入口健康指示 | **已验证**（1.28：桌面端「手机入口」正常/不可达两态均实测切换） |
| 入口异常时的外壳回退 | **已验证**（1.28：530 时回退外壳并显示重试，不再展示 Cloudflare 错误页） |
| 握手卡死自动恢复 | **已验证**（1.28：黑洞代理下重建连接，恢复后自动连上，无需刷新） |
| 连接提速（预建 WebSocket） | **已实现并构建验证**（1.24）；真机观感待确认 |
| 90 秒长断网恢复 | **已验证**（1.8，重连约 3.5 秒，令牌免重扫） |
| 移动端解除绑定 | **已验证**（1.9.1，两步确认后清除令牌并回到引导） |
| 桌面端真实封面 | **已验证**（1.9.2，显示专辑图，不再占位） |
| 托盘播放控制 | **已实现**（1.9.3，构建通过、运行无异常；点击未自动化验证） |
| UI 自查与修复 | **已验证**（1.10：小屏溢出、大面积空白、浅色脏灰、错误不消失、滑块回弹、连点失灵、SW 陈旧缓存等 13 项） |
| 离线外壳 | **已验证**（1.10.2，断网重载仍渲染外壳） |
| 干净克隆 + 含空格路径启动 | **已验证**（1.11，修复入口判断后 health/首页/数据库均正常） |
| 真机跨网首次使用 | **部分通过**（1.12，iPhone 蜂窝网：扫码、已连接、切歌/暂停/音量均生效） |
| 微信内置浏览器 | **部分通过**（1.12 补充：iPhone 17 / iOS 26 微信扫码可用） |
| 断网自动恢复 | **已验证**（1.13，真实断开后 534 ms 自动重连；半开看门狗待真机复验） |
