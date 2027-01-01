# Orange Remote 手机重连与局域网直连交接

2027-01-01 · 本地开发分支 `codex/mobile-remote-review` · 未发布

> **真机排查与网络提示（2027-01-01，提交 `203f079` 及手机端提交，本地未推送/未上线）**：实机验证中发现网易云新进程的无障碍内容树未构建时，旧触发条件（MSAA `accChildCount==0`）不成立导致进度与点歌全部不可用；已改为播放键缺失时限频只读 `accHitTest` 触发建树（真机 1.3 秒内恢复 `Progress: available`），并补充诊断日志。手机端新增状态栏「直连/云端」徽标（仅通道打开且有 4 秒内 pong 显示直连）与换网 1.6 秒探测重建（期间显示重试提示）。已知限制：网易云“播放详情页”（黑胶+歌词页）无障碍树无进度控件/时间文本，详情页期间无进度条且点歌确认超时，收起回主界面恢复。
> **P2 真机验证准备（2027-01-01，本地未推送/未上线）**：按 [P2 真机验证清单](P2_REAL_DEVICE_CHECKLIST.md) 执行。手机端用 `?diag=1` 打开右下角排查面板（`?diag=0` 关闭，默认不挂载），只在数据通道已打开且有 4 秒内 pong 时显示直连；按指令+路径记录回执与真实状态确认耗时、结果和中位/P95，可复制 JSON（不含令牌、绑定码、SDP、地址、歌曲）。新增 `tools/check-diag.mjs`（记录器单测、面板交互与健康判定、真实 RemoteClient 云端路径/回执/状态确认/失败/超时/覆盖），`check-lan-integration` 增加 `path=lan/cloud`、健康状态与超时记录断言；慢速 1500ms 读回 5 次回执 36–58ms、状态 1549–1594ms。本机已试构建目录版 `EnableLanDirect=true` 测试包到 `.temp/p2-test/`（未启动，`datachannel.dll` 与程序同目录）。
> **Codex 第二轮审查修复（2027-01-01，提交 `c97a1b3`，本地未推送/未上线）**：撤销授权区分待确认与云端已确认，撤销立即生效、失败/断线保留意图并持久化到 `pending-revocations.json`，重连自动查询列表并有限次幂等补发，云端确认后才完成；界面显示等待联网与自动重试文案。直连/云端取消、连接替换、超时和释放路径清理 `_cloudPending` 并写入终态，保留去重不重放，已开始指令按真实结果收尾；旧连接清理不会误删新记录。Codex `check-pending`/`check-close` 均 `pending:0` 且只执行一次 `next`，`retry` 诊断 `automatic:1`；新增 `check-revocation-recovery` 4 项、`check-command-lifecycle` 3 项与 `check-lan-stress`（100 次真实 WebRTC 建断、20 次路径切换、慢回读连续指令、3 绑定并发、5 轮重连撤销）通过，资源无持续增长；既有直连回归、慢速约 50ms 回执与 36 秒保活通过。未部署、未推送、未操作真实播放器或桌面；真实 iPhone/Safari 仍待验证。

> **Codex 审查修复（2027-01-01，提交 `d85310d`，本地未推送/未上线）**：默认构建撤销记录与执行前核验移出 `LAN_DIRECT`，普通排队与队列点歌均拒绝撤销后未开始指令；云端在手机主动解绑/删除会话时发送 `binding.revoked`，旧中转保持兼容但不提供该通知。直连就绪通知与首条状态任意顺序均可建立直连：首次 epoch 初始化不清理就绪通道，`lan.available` 可携带桌面 epoch，旧连接/旧 epoch 仍隔离。Codex 独立脚本复测两构建 `revokedCommandRan=false`、两顺序 `isLAN=true`/`cloudCommands=[]`/`next` 一次；正式回归 `tools/check-command-revocation.mjs` 与 `tools/check-lan-ordering.mjs` 新增覆盖手机先上线、电脑后启动/重启；其余回归与约 50ms 回执保持。未部署、未推送、未操作真实播放器或桌面；剩余 P2 真机验证。

> **本轮完成状态（2027-01-01，本地未推送/未上线）**：分支现有 `f9d2827`（P0 回执与串行执行解耦）、`018278b`（P1 换机重绑/网络切换/授权边界/断线恢复与回归）、`c6e1953`（原工作树自动登记文档按路径保存）、`d85310d`（Codex 审查两项修复与正式回归）。慢速 1500ms 读回连续 5 次首条回执 50–54ms、首条状态 1560–1568ms，均早于状态 >1000ms；直连集成 10 项、手机会话/权限 6 项、缺原生库兼容、跨 36 秒心跳边界保活及原有回归通过。默认桌面构建仍不含直连，云端方案不变，未操作真实播放器/桌面，未部署或推送。以下 P0/P1 方案保留为验收依据；剩余为文末 P2 真机跨设备验证（待用户方便时配合）。

## 给接手 Agent 的任务

在 `H:\OrangeRemote-0.4.5` 继续。先看 `AGENTS.md`、`doc/HANDOVER.md` 和 `doc/ROADMAP.md`，再检查 `git status --short --branch` 和最近提交。聊天当前目录 `H:\Network-Music-Remote-Control` 是历史副本，只借用其中的 .NET SDK。工作树有其他未提交的自动登记文档，保留原样并按路径提交。

优先修复**直连执行回执被播放器复查阻塞**，用下方 1500 ms 诊断证明改善。随后做授权、并发、重新配对和网络切换回归。已有测试使用同机无界面浏览器和模拟播放器。不要接管用户桌面、操控真实播放器、替换已安装客户端、改防火墙或获取真实凭据。手机实测由用户方便时配合。没有新的上线同意，不部署、不推送。项目中的 `orange-remote-staging` 是正式服务。

### 现状

| 本地提交 | 代码和结果 |
| --- | --- |
| `c325111` | 此前的手机旧授权恢复修复，线上对应独立提交 `7ca82fd`。线上范围以路线图为准。 |
| `c696110` | 修好离线期间撤销后手机反复重连、重新绑定时核对码被遮挡、桌面 WebSocket 多字节字符跨帧处理与消息大小限制、成功握手后重试次数不重置。只有明确的 401 + INVALID_TOKEN 才认定会话失效，临时网络异常保留绑定。 |
| `8ccbbc2` | 实验性直连、自动回退、云端信令与测试。也补了云端撤销前的设备归属检查，防止另一台电脑用不属于它的绑定 ID 断开手机连接。若单独发修复，需把归属判断及对应测试独立提取。 |

**推荐将修复与新功能分开发版。** 上述后两项仅保存在本机。默认桌面构建不含直连能力，现有用户继续用云端。不要把整条开发分支当作 v0.4.5 补丁发布。

## 先复现，后修改

本机已装 Node 22、.NET 10、Chrome 和项目依赖。以下命令在 PowerShell 中执行，使用本机缓存的原生包。全新环境请先按交接文档安装依赖，缺少本机离线源时用已配置的 NuGet 源还原项目。

```powershell
Set-Location 'H:\OrangeRemote-0.4.5'
$env:DOTNET_ROOT='H:\Network-Music-Remote-Control\.temp\release-hardening\dotnet'
$env:Path="H:\tools\node22;$env:DOTNET_ROOT;$env:Path"
$env:NMRC_BROWSER='C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:DOTNET_CLI_TELEMETRY_OPTOUT='1'
git status --short --branch
git log -4 --oneline
npm.cmd run build --workspace=@nmrc/protocol
dotnet build tests/lan/lan.csproj --source .temp/lan-proof -p:NuGetAudit=false
if ($LASTEXITCODE -ne 0) { throw 'LAN fixture build failed' }
node tools/check-lan-integration.mjs
$env:NMRC_LAN_TEST_READBACK_MS='1500'
try { node tools/check-lan-integration.mjs } finally { $env:NMRC_LAN_TEST_READBACK_MS=$null }
```

需要一个可用的私有 IPv4 网卡。测试信令只监听回环地址，浏览器和 C# 进程之间走真实 WebRTC，使用云端实际的 `isLanSdp` 验证双方协商内容。云端路由由本地测试替身模拟，播放器用固定歌曲和音量。另有 Miniflare 测试覆盖真实中转逻辑。尚未把完整 WPF 客户端、真实中转、iPhone 和网易云串起来测。

慢速用例在 `tests/lan/Program.cs` **提交成功回执之后**等 1500 毫秒再发送新状态。当前记录为首条回执 1608 ms，首条状态 1609 ms，六个功能断言都通过。观察输出中的 `Diagnostic`，现有六个 PASS 不代表通过延迟要求。延迟来自故意设置的测试条件，不能拿来估算网易云的实际切歌耗时。

## 直连目前怎么工作

1. 原有配对与云端 WebSocket 继续负责身份、在线状态、撤销和协商。电脑收到 `lanVersion: 1` 后声明可用，手机前台自动申请。云端按电脑、授权、具体手机连接和电脑会话编号隔离，限制协商次数与通道数量。代码在 `apps/cloud/src/relay.ts` 的 `lanSignal`、`releaseLan` 和 `apps/cloud/src/lan.ts`。
2. 电脑 `apps/desktop/Net/LanPeer.cs` 通过 libdatachannel 创建加密数据通道。只发送私有 IPv4 UDP 主机候选，不配置外部 STUN/TURN。手机 `apps/web/src/lan.ts` 用浏览器 WebRTC 响应，答案不携带手机候选地址。电脑的局域网候选地址会经过信令，请勿记录 SDP。两端实际连通且 ping/pong 成功后才用直连。私有地址也可能属于 VPN，不能据此断言同一 Wi-Fi。
3. `apps/web/src/remote.ts` 将播放、暂停、播放切换、上／下一首、系统音量和静音优先发到直连。桌面按白名单重新构造消息，沿用原命令 ID 去重和真实状态回读。未发送时可以走云端，直连已经收下的指令即使丢回执也不补发。仍需保留云端同步状态、封面、队列、点歌、播放器单独音量、进度、播放模式和定时等功能。当前方案不支持彻底断网后独立使用。
4. 手机隐藏、撤销、重连或电脑会话变化时关闭旧通道。电脑同时检查当前连接、绑定、会话、消息时效及云端心跳。断网与撤销存在时序边界，仍需验证网络分区时的行为。

## 下一步按优先级实施

> P0 与 P1 已按下方验收线实现并记录于路线图/测试日志；本节保留原始要求，P2 仍需用户方便时进行真机配合。

### P0 让回执及时送出，并继续等待真实状态

- 定位到 `apps/desktop/Net/RelayClient.Lan.cs` 的 `RunLanAsync`。第 105 行先排空 Outgoing，第 118 行又在同一循环等待完整的 `DispatchLanAsync`。后者进入 `RelayClient.HandleMessageCoreAsync` 和 `apps/desktop/AppService.cs` 的 `HandleCommandAsync`。第 686 行已经报告执行结果，随后 `SyncStateAfterCommandAsync` 会耗时复查。`ReportCommandResultAsync` 只把回执放进队列，直至整个处理函数返回，循环才有机会发出去。等待期间 ping/pong 也可能被堵住。
- 建议每个 peer 保留一个独占原生句柄的收发循环，只处理收发、校验、心跳和清理。普通指令放入有界队列，单个消费者按顺序执行。所有原生读写和 Dispose 仍留在收发循环，避免两个线程同时碰同一个原生缓冲区。发送队列优先保证回执，状态可保留最新一份。队列满时给出明确失败或关闭通道，禁止无限堆积和自动重发。
- 让普通云端指令和直连指令共用同一串行入口，避免共同写入 AppService 的计时、基准状态和读回字段。当前 `_lanCommands` 只串行化直连一侧。绑定撤销、连接控制、心跳不要排在慢命令之后。保留现有队列点歌的独立取消逻辑。将回执路由绑定到原始 peer、epoch 和 commandId，防止迟到回执流入新连接。发送直连回执时不要等待云端发送完成。
- 电脑撤销时先使 peer 失效、取消仍在排队的任务，消费者执行前再次核验身份、会话和过期时间。结束时观察后台任务异常并等待清理。回执仅代表执行接口返回，手机继续用实际曲目或音量变化确认结果，不得提前改歌名。
- 建议验收线为同机慢速诊断连续 5 次，首条回执均早于状态至少 1000 ms，首条真实状态不得早于模拟回读，且只有一次 next。把这一点加入自动断言。慢回读期间 ping/pong 应继续。撤销测试目前特意阻塞旧回调，改造后旧通道若已提前关闭也应算安全，仍须断言撤销后的下一首执行次数为 0。

### P1 关闭会话与网络边界风险

以下是待验证风险，尚无证据表明它们都在用户手机上发生。

| 场景 | 改动与验收 |
| --- | --- |
| 换电脑重新绑定 | `remote.ts` 按旧 cloudEpoch 拒绝更小编号。增加从电脑 A 的 epoch 9 重新绑定到 B 的 epoch 1 用例。把状态比较限制在同一设备和当前有效连接内，拒绝旧 socket 和旧直连的迟到消息。同一 epoch 的低 seq 云端副本不能覆盖新状态。 |
| 授权被撤销或失联 | 分别测桌面撤销、手机退出、管理端停用、连接被取代、只阻断云端。验证请求排队后撤销仍不执行，恢复连接后也不补发。桌面有 35 秒云端新鲜度门限，检查首次心跳接近该边界的情况。授权无法确认时停止直连，不能靠同一局域网获得权限。 |
| 切换网络和后台恢复 | 手机隐藏后关闭连接，返回前台重新协商。模拟网络路径断掉而云端连接仍在，检查下一条新指令及时回云。若同网恢复不能再次直连，增加有退避的重协商，避免重复建连和反复弹权限。 |
| 兼容与隐私 | 用新版手机配旧电脑、旧手机配新版电脑、旧云端、无原生 DLL、拒绝局域网权限、访客 Wi-Fi 隔离分别测试。不能拖延原有扫码和云端控制，不能打印令牌、SDP 或完整地址。检查多网卡和 VPN 候选筛选、包来源、原生库许可及单文件安装更新。 |

### P2 用户方便时再做跨设备验证

> 真机已验证：检查直连/回退/锁屏/重启/撤销/主屏幕/切网与前述网络提示；**已知限制**：网易云“播放详情页”（黑胶+歌词页）没有可读的进度控件或时间文本，详情页期间手机不显示进度条，点歌确认也会超时；收起详情页（左上角 `∨`）回主界面即恢复。

> 操作步骤、隔离构建和判定标准见 [P2 真机验证清单](P2_REAL_DEVICE_CHECKLIST.md)；下面保留验收目标原文。

1. 使用独立测试配置和可供手机安全访问的测试站点。先让测试版电脑和 iPhone 在同一路由器下，电脑有线连接也可。用 Safari 和添加到主屏幕两种入口，按原扫码流程授权一次。
2. 调试界面只在通道已打开且最近有 pong 时显示直连。记录每条命令实际走的路径、执行回执、读取真实变化的时间和执行次数。分别测上／下一首、暂停恢复、系统音量、静音。对比同一设备、同一播放器下云端和直连各 20 次的中位数及 P95。
3. 锁屏 1 分钟和 5 分钟后恢复。验证先收到真实快照再刷新 UI，切网时不重复切歌。仅在用户同意时测蜂窝网络。手机未收到撤销通知时，旧连接也不能继续操作。
4. 若 Safari、路由器或权限限制使直连不稳定，保持默认关闭，保留独立修复和原云端路径。无须强求新功能上线。

## 回归与证据（修复前基线：P0/P1 修复前首轮记录，最新结果见 [测试记录](TESTING.md)）

```powershell
node node_modules/typescript/bin/tsc --noEmit -p apps/web/tsconfig.json
node node_modules/typescript/bin/tsc --noEmit -p apps/cloud/tsconfig.json
npm.cmd run test --workspace=@nmrc/protocol
npm.cmd run test --workspace=@nmrc/cloud
node tools/check-queue-transport.mjs
node tools/check-cloud-reconnect.mjs
foreach ($mode in 'false','true') {
  $build=".temp/lan-proof/checks-$mode"
  dotnet build tests/desktop/Nmrc.Desktop.Checks.csproj --source .temp/lan-proof "-p:EnableLanDirect=$mode" -p:NuGetAudit=false --artifacts-path $build
  if ($LASTEXITCODE -ne 0) { throw 'Desktop checks build failed' }
  $app=Get-ChildItem "$build/bin" -Recurse -Filter 'Nmrc.Desktop.Checks.dll' | Select-Object -First 1
  dotnet $app.FullName
  if ($LASTEXITCODE -ne 0) { throw 'Desktop checks failed' }
}
```

本机 Windows x64、Node 22.23.5、.NET 10、无界面 Chrome。两端 TypeScript 检查通过。日志在本地忽略目录 `.temp/lan-proof/`，换机器需重跑。

| 日志 | 实测 |
| --- | --- |
| `protocol.log`、`cloud.log` | 协议 53/53，中转 43/43，包含协商隔离、归属、关闭和兼容。 |
| `queue-transport.log`、`cloud-reconnect.log` | 队列 32/32，重连与重新配对 8 项通过。 |
| `checks-false.log`、`checks-true.log` | 普通和直连桌面构建各 81 条 PASS，未操作真实播放器。 |
| `integration.log`、`slow.log` | 两种条件各 6 项通过。双向心跳、直连下一首与真实传输回读、延迟重复去重、下一条指令回云、丢回执不补发、撤销后旧通道不能执行。慢速诊断仍显示 P0 问题。 |
