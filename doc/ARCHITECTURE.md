# 架构说明

说明系统组成、数据流、关键设计决策与失败处理。实现细节以代码为准，
接口字段见 [API.md](API.md)，实测结论见 [TESTING.md](TESTING.md)。

---

## 1. 目标与硬约束

| 约束 | 架构含义 |
| --- | --- |
| 免公网 IP / 免端口映射 / 免 VPN | 桌面端**主动出站**连后端；后端必须公网可达 |
| 免注册扫码 | 一次性绑定码换取长期绑定令牌，无账号体系 |
| 状态唯一事实来源 | 只有桌面端读实机后上报的状态可展示；手机端不做本地推断 |
| 能力按实测降级 | 能力标志随状态上报，前端不硬编码「假定支持」 |
| 安全隔离与即时撤销 | 令牌摘要存储、指令白名单、撤销后立即断连 |
| 手机端免安装 | 移动端为同源托管的 PWA |

---

## 2. 组成

```
┌──────────────┐   WSS(出站)   ┌──────────────────┐   WSS   ┌───────────────┐
│ 桌面客户端    │ ────────────> │  中转后端         │ <────── │ 手机 PWA      │
│ .NET 8 WPF   │ <──────────── │ Node + ws + SQLite│ ──────> │ Vite + TS     │
└──────┬───────┘               └──────────────────┘         └───────────────┘
       │ SMTC / 媒体键 / CoreAudio
       ▼
┌──────────────────┐
│ Windows 播放器    │  网易云等，注册 SMTC 会话
└──────────────────┘
```

| 模块 | 职责 | 关键文件 |
| --- | --- | --- |
| 协议 | 消息类型、运行时校验、常量 | `packages/protocol/src/{types,validate}.ts` |
| 后端 | 鉴权、绑定、指令转发、状态转发、封面缓存 | `apps/server/src/{hub,store,index}.ts` |
| 桌面端 | 播放器适配、状态上报、指令执行、托盘与界面 | `apps/desktop/{AppService,Net/RelayClient}.cs`、`Players/` |
| 移动端 | 绑定引导、控制界面、重连、PWA 离线外壳 | `apps/web/src/{main,remote,view,storage}.ts` |
| 工具 | 播放器探测、界面操作、截图、验证脚本 | `tools/`、`apps/server/test/` |

---

## 3. 运行时模型

| 模块 | 并发模型 | 说明 |
| --- | --- | --- |
| 后端 | 单进程 Node 事件循环 | `Hub` 用内存 Map 管理连接与最近状态；SQLite 为同步驱动（better-sqlite3） |
| 桌面端 | WPF UI 线程 + 线程池 | `RelayClient` 单读循环 + 心跳循环；`AppService` 事件回调 `async void`，异常需自行兜住 |
| 移动端 | 浏览器单线程 | `RemoteClient` 维护一条 WebSocket，重连采用指数退避 |

后端不做无状态横向扩展设计：连接映射与状态缓存都在进程内存。
若需多实例，必须先引入共享状态与按设备粘性路由（当前未实现，也不建议在首版做）。

---

## 4. 数据模型

### 4.1 SQLite（持久化）

| 表 | 关键列 | 说明 |
| --- | --- | --- |
| `devices` | `id` `name` `token_hash` `created_at` `last_seen_at` | 桌面端设备；令牌只存 SHA-256 |
| `pairings` | `code_hash` `device_id` `expires_at` `consumed_at` | 一次性绑定码，0 表示不自动过期；原子消费 |
| `bindings` | `id` `device_id` `token_hash` `client_name` `bound_at` `last_seen_at` `revoked_at` | 移动端授权；撤销为软删除 |
| `covers` | `id` `device_id` `mime_type` `data` `size` `created_at` | 封面 BLOB，内容寻址，按时间淘汰 |

WAL 模式、外键开启。**播放状态不落库**。

### 4.2 进程内存

| 结构 | 内容 | 生命周期 |
| --- | --- | --- |
| `desktops` | `deviceId → 连接` | 设备在线期间 |
| `mobiles` | `bindingId → 连接集合` | 同一授权全部窗口在线期间 |
| `states` | `deviceId → 最近一帧状态` | 设备重连时清空该键 |
| `rateBuckets` | `bindingId → 令牌桶` | 解绑时删除 |
| `seenCommands` | `bindingId:commandId → 时间` | 60 秒后清理 |

---

## 5. 关键流程

### 5.1 首次注册与扫码绑定

```
桌面端 --POST /api/device/register(Bearer 注册令牌)--> 后端: {deviceId, deviceToken}
桌面端 保存 %APPDATA%\Nmrc\config.json
用户点「生成二维码」→ desktop.pair.request → pair.offer(一次性码, expiresAt=0)
手机扫码 → mobile.bind(码) → 后端原子消费 → bind.success(长期 bindingToken)
后端随即推送 state.update 与 presence.update
```

同一设备重新申请码会使旧码立即失效；新二维码不按时间过期，仍只可使用一次。
桌面端同一设备的新连接会顶替旧连接（4001）；同一移动授权允许多窗口同时在线，撤销时全部断开。

### 5.2 状态上报

```
SMTC 事件 + 300ms 轮询兜底 → SmtcPlayerAdapter.GetSnapshotAsync()
  → 指纹去重（状态/曲目/封面/音量/静音/进度）
  → AppService.ReportStateAsync → desktop.state
  → Hub: 丢弃 seq 更小的快照；seq 相同但内容变化必须转发
  → 广播给该设备所有有效绑定的移动端
```

**为什么双通道**：部分播放器不触发 SMTC 事件；仅靠事件会漏状态变化。
指纹去重避免静止时刷屏。

### 5.3 指令闭环

```
手机 mobile.command
  → Hub 校验：已鉴权 / 绑定有效 / issuedAt 30s 内 / 未重复 / 未超频 / 设备在线
  → command.dispatched 回执（仅表示已送达）
  → desktop 收到 command.relay
  → 白名单映射 → 执行（SMTC TryPlay/TryPause、媒体键、CoreAudio）
  → desktop.command.result（真实结果）
  → 以 60/90/130/180/250/320/400/500/600 ms 递增间隔复查真实状态（累计 ≈2.5 s）
     任一时刻检测到变化即上报并结束复查
  → 手机收到 state.update 后才更新界面
```

复查窗口的由来：网易云切歌实测响应可超过 2 秒，单次读取会拿到旧状态。

### 5.4 解绑 / 撤销

```
手机 mobile.unbind  或  桌面端 desktop.revoke
  → bindings.revoked_at 置位
  → 服务端向该绑定发 revoked 并 4003 关闭连接
  → 该绑定后续任何指令立即被拒（即使使用的连接建立于撤销之前）
```

### 5.5 断线与重连

| 端 | 机制 |
| --- | --- |
| 桌面端 | 连接断开 → 指数退避 `2^n` 秒（上限 30 s）重连；致命错误（凭证失效）停止重连 |
| 移动端 | 断开 → 退避 1 s 起、上限 30 s 重连；收到 `revoked` 或致命错误后清除凭证回引导页 |
| 服务端 | 每 25 s `ping`，50 s 内无任何消息即 `terminate` |

桌面端连接成功后立即 `SyncCurrentStateAsync`；移动端握手成功后主动发
`mobile.state.request` 获取基准（静止时桌面端不会主动上报）。

---

## 6. 一致性设计（重要）

| 规则 | 原因 |
| --- | --- |
| 状态只能由桌面端上报 | 手机端乐观更新会与实机不一致 |
| `seq` 仅丢弃更小值，相同值必须转发 | 指令执行后同 `seq` 但内容已变（SMTC 内部序号不变），丢弃会让手机看不到变化 |
| 桌面端重新握手时清空该设备状态缓存 | 重启后 `seq` 从 0 重新计数，旧缓存的高 `seq` 会让所有新状态被当成乱序丢弃（曾导致手机状态永久冻结） |
| 指令后递增间隔多次复查 | 播放器响应延迟未知，固定等待要么慢要么漏 |
| 能力标志随每帧上报 | 播放器切换/升级后能力可能变化，界面需实时降级 |
| `error` 允许 `null` | 桌面端成功时序列化为 `null`；早期校验会因此丢弃 `command.result` |
| 封面 MIME 规范化 | 播放器返回复合类型（`image/jpeg,image/jpe,image/jpg`），否则被白名单拒绝 |

---

## 7. 播放器适配层

`IPlayerAdapter` 定义统一能力：状态快照、执行指令、读取封面、能力声明。

- 当前实现：`SmtcPlayerAdapter`（Windows SMTC + 全局媒体键 + CoreAudio）。
- 可选 `IPlayerSelection` 提供会话来源列表与固定目标，配置 `PreferredPlayerId=null` 保持跟随系统。固定来源采用精确 app ID 匹配、缺失时等待，切歌不走全局媒体键；切换目标期间丢弃过期的异步元数据结果。
- 能力**不写死**：按 SMTC 的 `IsPlayEnabled` / `IsPauseEnabled` / `IsPreviousEnabled` /
  `IsNextEnabled` / `IsPlaybackPositionEnabled` / `IsShuffleEnabled` / `IsRepeatEnabled`
  动态生成 `capabilities`。
- 新增播放器只需实现该接口；**不要为单个播放器写特例绕过**。
  先确认它是否注册 SMTC 会话；未注册再考虑专用适配器。

已知边界：网易云 3.1.43 的 `seek` / `playMode` / 专辑信息不可用；
音量只能改 Windows 系统主音量（界面已明示）。
0.3.2 已复核本机网易云 3.1.45 的循环/进度同样不可用；Orpheus 仅为未交付的候选，不能用启动协议成功代替模式或进度读回。

定时仍由 `AppService` 管理，沿用 `sleep-timer.txt` 截止时间格式；设置、延长、取消与到期使用同一状态锁排序，延长不使用手机快照估算。正常退出取消运行中的任务但保留未来截止时间；启动丢弃已过期记录。活动定时周期性发送剩余值，发送不阻塞本机到点暂停，同一时刻最多一个倒计时发送任务。

---

## 8. 安全模型

信任边界：**后端不信任任何客户端输入**，所有消息先过 `packages/protocol` 的运行时校验。

| 面 | 措施 |
| --- | --- |
| 设备注册 | 需 `NMRC_REGISTRATION_TOKEN`；未配置则拒绝注册 |
| 凭证 | 只用 SHA-256 摘要落库；明文仅签发时返回一次 |
| 绑定 | 一次性码 + 原子消费；不按时间过期，重新生成即时作废旧码 |
| 指令 | 名称白名单、参数范围校验、30 秒时间窗防重放、按绑定令牌桶限流、`commandId` 去重 |
| 授权撤销 | 软删除 + 立即断连 + 后续指令拒绝 |
| 传输 | 生产必须 HTTPS/WSS；生产建议后端只监听 `127.0.0.1` |
| 静态资源 | 路径穿越防护；未知路径回退 `index.html` |
| 日志 | 客户端日志只写本机 `%TEMP%`；不记录令牌与绑定码明文 |

客户端侧的信任假设：手机端只持有**单个**绑定的令牌，泄露影响面限于该绑定，
可由电脑端随时撤销。

---

## 9. 可扩展点

| 需求 | 接入方式 |
| --- | --- |
| 新播放器（QQ 音乐等） | 实现 `IPlayerAdapter`；SMTC 可用则零改动 |
| 微信小程序 | 复用 `packages/protocol` 与后端，仅重写 UI 层 |
| 多电脑切换 | 一个移动端绑定多设备需扩展协议（当前绑定是 1:1） |
| 播放进度 / 模式 | 播放器能力可用后，前端按 `capabilities` 自动渲染，无需改协议 |
| 水平扩容 | 需共享状态存储 + 按设备粘性路由，当前未实现 |

---

## 10. 已知限制与权衡

1. **单进程内存状态**：后端重启后状态缓存丢失，由桌面端重连重报；连接全部断开重连。
2. **免费隧道不可用**：验证期的 quick tunnel 有 429 限流、帧丢失与跨境高延迟，
   不能作为生产或验收环境（见 TESTING 1.3）。
3. **播放器 SMTC 回写节奏**：暂停/恢复的状态回写可延迟 0.6–1.5 秒，属播放器侧，
   中转层无法优化；界面以等待态呈现，不伪造状态。
4. **封面存 SQLite BLOB**：实现简单、无外部依赖；封面量大时应换对象存储。
5. **移动端为同源假设**：默认用 `location.origin` 连后端，跨源调试需 `?server=`；
   封面与氛围色已跟随该基址。
6. **无账号体系**：令牌即身份，换手机需重新扫码绑定。
