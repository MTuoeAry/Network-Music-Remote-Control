# 局域网直连 P2 真机验证清单

2027-01-01 · 分支 `codex/mobile-remote-review` · 未上线、未推送

本清单只做验证：不改正式 Worker（`music.orangestar.asia`）、不替换已安装客户端、不动真实配置与授权数据。
验证对象是默认关闭的局域网直连（`EnableLanDirect=true` 构建）在真实 iPhone/Safari、真实路由器与真实网易云下的表现。

## 1. 目的与通过标准

全部场景通过后，才评估是否把直连作为默认能力准备发布；任何一项不稳定，都保持默认关闭，只保留云端路径和独立修复。

- **功能**：同一 Wi-Fi 下自动建立直连并优先使用；直连不可用时自动回云端；条件恢复后自动再直连。
- **正确性**：每条指令只执行一次（播放器只变化一次）；界面等到电脑真实状态才更新。
- **安全**：撤销授权后手机立即失效（含未收到撤销通知的旧直连）；断网期间发起的撤销不丢、不误恢复。
- **体验**：锁屏 1 分钟 / 5 分钟恢复后先同步最新状态再可操作；切网不重复切歌。
- **性能**：用排查面板记录每条指令的“回执耗时”和“真实状态确认耗时”，对比直连与云端的中位数/P95；只记录实际值，不设人为门槛。

## 2. 准备（由所有者执行，全部隔离）

### 2.1 测试云端：独立 Worker、独立授权库

正式 Worker 不动。仓库自带的开发配置会部署单独的 `orange-remote-dev` Worker（自己的 SQLite 数据、`SELF_ENROLLMENT_ENABLED=true`、无正式域名路由）：

```powershell
npm run build:cloud
npx wrangler deploy --config apps/cloud/wrangler.jsonc
```

部署输出会给出 `https://orange-remote-dev.<账号子域>.workers.dev`，下文用 `<TEST_HOST>` 代替。

- 需要 Cloudflare 账号已开启 workers.dev 子域；若未开启，可在测试配置临时加一条未占用的子域路由，验证后删除。
- 若 `npx wrangler whoami` 提示登录过期或未登录，先执行 `npx wrangler login` 完成浏览器授权再部署。
- 不要把测试地址、令牌写进仓库或聊天；仓库已有的 `wrangler.jsonc` 不需要改。
- 当前工作树若没有可用的 wrangler，使用已有云端工作树里的 `npx wrangler`（参数、配置相同）。
- 如果这次不希望部署到公网，可先只做 2.2–2.3 的本地准备，等确认时间再执行本节。

验证结束后清理，避免留下可被扫描的测试服务：

```powershell
npx wrangler delete --config apps/cloud/wrangler.jsonc
```

（也可在 Cloudflare 后台删除 `orange-remote-dev` Worker 及其 Durable Object 数据。）

### 2.2 测试桌面端：`--profile` 隔离，不覆盖已装客户端

用目录发布（已确认 `datachannel.dll` 与程序同目录；单文件发布的原生库加载未实测，不用于本次验证）：

```powershell
dotnet publish apps/desktop/Nmrc.Desktop.csproj -c Release -r win-x64 --self-contained true `
  -p:PublishSingleFile=false -p:DebugType=none -p:EnableLanDirect=true -o .temp/p2-test/desktop
```

先完全退出正在使用的正式客户端（托盘 → 设置 → 退出客户端），避免两个客户端争用同一播放器会话；验证结束再启动正式客户端。

为测试进度准备独立配置目录（只写服务地址，不复制任何真实配置、备份或授权文件）：

```powershell
New-Item -ItemType Directory -Force .temp/p2-test/profile | Out-Null
'{"ServerUrl":"wss://<TEST_HOST>/ws","DeviceId":null,"DeviceToken":null,"DeviceName":"P2-Test-PC","AutoStart":false}' |
  Set-Content -Encoding utf8 .temp/p2-test/profile/config.json
Start-Process .temp/p2-test/desktop/Nmrc.Desktop.exe -ArgumentList '--profile', (Resolve-Path .temp/p2-test/profile).Path
```

初始配置必须同时带有 `ServerUrl`、`DeviceId`、`DeviceToken`、`DeviceName`、`AutoStart` 五个字段（身份两项为 `null` 表示尚未登记）；缺字段会被当作损坏配置而停止启动，这是避免误丢原身份的保护。

- 首次启动会向测试云端自动登记设备身份，并在窗口显示二维码/配对链接（标题带“（测试）”）。
- `--profile` 使用独立互斥量，不会激活或退出已安装的正式客户端，也不注册自启。
- 配置、待确认撤销、定时记录都落在 `.temp/p2-test/profile/`，不改 `%APPDATA%\Nmrc`。

### 2.3 手机与排查面板

1. 手机与测试电脑连同一个 Wi-Fi（路由器未开 AP 隔离或访客网络隔离）。
2. 用 Safari 打开 `https://<TEST_HOST>/?diag=1`。同一浏览器之后直接打开即可；`?diag=0` 关闭面板。面板只在显式打开后挂载，未开启时页面与正式版一致。
3. 按桌面二维码完成一次授权（一次性配对码 5 分钟有效）。
4. 右下角出现「排查面板 · 仅本机」：
   - 连接行：`云端已连接 · 电脑在线` / `云端重连中…` 等；直连**只在数据通道已打开且最近有 pong 不超过 4 秒**时显示 `直连已建立（最近 pong x.xs 前）`，否则显示 `直连未建立，控制走云端` 或 `直连心跳超时，控制走云端`。
   - 汇总表：按「指令 + 路径（直连/云端）」统计次数，以及回执、真实确认的中位/P95（最近秩法，样本不够时显示实际值）。
   - 最近 10 条：`指令 · 路径 · 回执耗时 · 确认耗时 · 结果`（已确认/失败/超时/被新指令覆盖/已取消）。
   - `复制`：导出 JSON（`status`、`totals`、`groups`、`traces`、`exportedAt`），不含令牌、绑定码、SDP、地址、歌曲或队列内容；`清空` 重置统计；`收起` 折叠成一行。
5. 需要主屏幕入口也带面板时：在带 `?diag=1` 的页面用 Safari 分享 → 添加到主屏幕，入口会带着该参数打开。如果主屏幕入口没有面板（独立存储），该入口只做功能验证，量化在 Safari 标签页完成。
6. 提示：面板可能遮住右下角部分控件，可先点「收起」；每次测试前点「清空」避免旧记录混入统计。

## 3. 场景与通过标准

逐项记录：时间、场景、手机（机型 / iOS / Safari 或主屏幕）、通过与否、证据。面板复制的 JSON 存到 `doc/evidence/lan-direct-p2-<日期>/`。

| 编号 | 操作 | 通过标准 |
| --- | --- | --- |
| S0 | 打开 `?diag=1`，手机同 Wi-Fi，测试桌面端在线，等待建立 | 面板自动变成「直连已建立（最近 pong ≤2s）」，无需手动操作 |
| S1 | 直连下各操作一次：下一首、上一首、暂停、恢复播放、系统音量、静音 | 每条记录 `路径=直连`、`结果=已确认`；回执早于确认；播放器只变化一次 |
| S2 | 量化：每条指令直连 20 次、云端 20 次（方法见 3.1） | 每条指令只执行一次；汇总表给出直连/云端中位数与 P95，记录实际值 |
| S3 | 直连失效：手机切蜂窝（或关闭电脑 Wi-Fi / 退出测试桌面端），再操作 | 面板不再显示已建立直连；指令 `路径=云端` 且确认成功；不重复执行 |
| S4 | 恢复同 Wi-Fi（或重新打开测试桌面端），再操作 | 数秒内自动重新直连，面板回到「直连已建立」，下一条指令 `路径=直连` |
| S5 | 锁屏 1 分钟、5 分钟后回到前台；期间让电脑换 1–2 首歌 | 先显示电脑最新真实状态，不闪回旧歌；恢复后可控制；锁屏期间无重复切歌 |
| S6 | 电脑重启测试桌面端（或重启电脑后再打开测试版） | 手机自动恢复直连；后续指令只走直连、只执行一次 |
| S7 | 正常撤销：在测试桌面端撤销该手机授权 | 手机立即回到授权失效/扫码引导，直连关闭；无法再控制 |
| S8 | 断网撤销：测试桌面端先断网再点撤销，然后恢复网络 | 界面显示“等待联网后完成撤销”；旧手机立刻无法控制（含旧直连）；恢复联网后自动完成撤销；其他已授权设备不受影响 |
| S9 | 主屏幕入口（添加到主屏幕） | 免重扫即可使用；控制、后台恢复、换歌后同步与 Safari 一致 |
| S10 | 网络切换：Wi-Fi ↔ 蜂窝来回 2–3 次，每次切后操作 | 切到蜂窝走云端，切回同 Wi-Fi 自动恢复直连；不重复切歌；`pending` 最终清零 |

### 3.1 S2 量化方法

1. 直连下依次做：下一首 ×20、上一首 ×20、暂停/恢复 ×20、系统音量 ×20、静音 ×20。每次等界面确认后再做下一次（连点“下一首”会把上一条标成“被新指令覆盖”，不计入确认统计）。
2. 切到云端路径：手机切蜂窝（或退出测试桌面端）使直连关闭，再按同样次数操作。
3. 切回同 Wi-Fi，确认 S4 通过。点「复制」，把 JSON 保存为证据。
4. 看 `groups`：`resultMedianMs/resultP95Ms` 是回执耗时，`confirmMedianMs/confirmP95Ms` 是真实状态确认耗时；对比 `name` 相同、`path` 分别为 `lan` 与 `cloud` 的两行。
5. 若某条指令出现 `failed`、`timeout`、`superseded` 比例异常，单独记录现场与网络环境，不删除记录。

## 4. 记录模板

每个场景一行：

`场景 | 手机（机型/iOS/入口） | 路径 | 预期 | 实际 | 证据文件`

并附面板复制的 JSON。`traces` 每条包含：`id`（指令编号前 8 位）、`name`、`path`、`resultMs`、`ok`、`confirmMs`、`confirmedBy`（`state` 表示真实状态确认，`result` 表示计时类指令以回执确认）、`outcome`。

## 5. 判定与后续

- 全部通过：记录结论，再决定是否把直连纳入默认构建并准备发布流程（另行评审，不在本次验证内）。
- Safari 后台恢复、路由器或权限导致直连不稳定：保持默认关闭，记录具体失败现象、iOS 版本与网络环境，只保留云端路径与已修复的独立问题。
- 任何场景出现重复切歌、撤销后仍可操作、或旧歌状态覆盖新状态：立即停止测试、保留 JSON 与录屏，按缺陷处理，不放宽断言。

## 6. 隔离与收尾

- 只使用 `--profile` 测试配置与测试 Worker；不复制、不提交真实 `%APPDATA%\Nmrc`、`*.device.json` 或 Wrangler 凭据。
- 面板不采集歌曲、令牌、SDP、地址，但仍包含操作时序；对外分享前先自查。
- 验证结束：手机打开 `?diag=0` 并删除测试用主屏幕图标；退出测试桌面端并删除 `.temp/p2-test`；删除测试 Worker；重新启动正式客户端。
