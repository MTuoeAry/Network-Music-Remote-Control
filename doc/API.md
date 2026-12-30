# 接口与协议参考

本文定义后端 HTTP 接口、WebSocket 协议与校验规则，与 `packages/protocol` 实现一一对应。
字段名统一 **camelCase**；所有消息为 JSON 文本帧（不支持二进制帧）。

> 协议版本：`PROTOCOL_VERSION = 1`；WebSocket 子协议标识：`nmrc.v1`。

---

## 1. HTTP 接口

HTTP 提供注册、媒体资源、授权恢复与客户端更新；不提供任意命令执行接口。

### 1.1 `GET /api/health`

健康检查，用于探活与反代配置验证。

```json
{ "ok": true, "time": 1796657970615 }
```

响应头含 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`。

### 1.2 `POST /api/device/register`

桌面端首次安装时注册设备，签发长期凭证。

| 项 | 值 |
| --- | --- |
| 鉴权 | `Authorization: Bearer <NMRC_REGISTRATION_TOKEN>` |
| 请求体 | `{ "deviceName": "EXAMPLE-PC" }`（可选，≤64 字符，默认「Windows 电脑」） |
| 请求体上限 | 8 KB |

响应 `201`：

```json
{ "deviceId": "dev_example", "deviceToken": "sbXRw90w..." }
```

错误：

| 状态 | 条件 |
| --- | --- |
| 403 `REGISTRATION_DISABLED` | 服务端未配置注册令牌（默认开发模式） |
| 401 `UNAUTHORIZED` | 令牌缺失或不匹配 |
| 413 `BODY_TOO_LARGE` | 请求体超过 8 KB |
| 400 `INVALID_BODY` | 请求体不是合法 JSON |

> 明文 `deviceToken` 只在此响应中出现一次，服务端只保存 SHA-256 摘要。

### 1.3 `GET /api/cover/:id`

读取封面图片。`id` 为内容寻址哈希，需匹配 `[A-Za-z0-9_-]{1,128}`。

- 命中：`200`，`Content-Type` 为存储的 MIME，`Cache-Control: public, max-age=31536000, immutable`
- 未命中：`404 { "error": "NOT_FOUND" }`

### 1.4 静态资源（可选）

设置 `NMRC_WEB_ROOT` 后，后端同源托管移动端 PWA：

- 未知路径回退 `index.html`（SPA 路由）
- 含路径穿越防护：解析后路径必须位于根目录内，否则按未命中处理
- `/assets/**` 长缓存；入口文件 `no-cache`

---

### 1.5 桌面客户端更新

`GET /api/desktop/update` 返回 `{ version, sha256, sizeBytes }`；
`GET /api/desktop/update/download?version=0.1.3` 下载该版本单文件 exe。
两者都要求 `Authorization: Bearer <deviceToken>` 与 `X-NMRC-Device-Id`，手机绑定令牌不能下载。

- 更新根目录：`NMRC_DESKTOP_RELEASE_ROOT`，默认仓库下 `artifacts/desktop-release`。
- `latest.json` 指向当前版本，`<version>.json` 与 `<version>/Nmrc.Desktop.exe` 保持不变；版本限定三段数字。
- 未授权 401、尚无更新 404、非法下载版本 400、元数据与文件不一致 503；只接受 GET。
- 响应禁缓存；下载不接收外部地址或任意文件路径。客户端验证长度、SHA-256 与 exe 版本后才安装。

## 2. WebSocket 连接

| 项 | 值 |
| --- | --- |
| 路径 | `/ws`（其他路径直接断开） |
| 子协议 | `nmrc.v1`（协商失败则拒绝升级） |
| 帧类型 | 仅文本；二进制帧返回 `INVALID_COMMAND` |
| 单帧上限 | 256 KiB（`maxPayload`）；普通客户端消息另限 64 KiB。封面原始字节最多 160 KiB，base64 后仍需满足单帧上限。含队列页的 `desktop.command.result` 可使用完整的 256 KiB，以容纳 Windows 转义后的中文元数据 |

### 2.1 角色与握手

| 角色 | 握手消息 | 说明 |
| --- | --- | --- |
| 桌面端 | `desktop.hello` | 用注册得到的 `deviceId` + `deviceToken` 鉴权 |
| 移动端（扫码） | `mobile.bind` | 用一次性 `pairingCode` 换取长期 `bindingToken` |
| 移动端（已绑定） | `mobile.hello` | 用 `bindingToken` 恢复会话 |

同一桌面设备的旧连接会被新连接顶替。同一移动授权允许多个窗口同时连接，撤销时全部以 **4003** 关闭。
`pair.offer.expiresAt=0` 表示不按时间过期；绑定码仍只可使用一次，重新生成会使旧码失效。

`GET /manifest.webmanifest` 根据有效绑定 Cookie 返回个人 `start_url`（`/#access=…`）；
未绑定或已撤销返回 `/`。固定 `id=/`，响应 `Cache-Control: private, no-store`、`Vary: Cookie`，Service Worker 不缓存。
个人入口仅恢复原绑定令牌，不创建新授权；入口包含凭证，勿分享，撤销后无法再次进入。

### 2.2 心跳

- 服务端每 **25 秒** 向所有连接发送 `{ "type": "ping", "ts": <ms> }`。
- 客户端必须回 `{ "type": "pong", "ts": <原 ts> }`。
- 服务端在发出 ping 后 **25 秒** 内未收到任何消息则 `terminate()` 连接。
  → 客户端总容忍窗口约 50 秒。
- 移动端 PWA、桌面客户端与全部测试脚本均已实现 pong；

> 自定义客户端务必回应心跳，否则长连接会在约 50 秒后被断开。

### 2.3 关闭码

| 码 | 含义 |
| --- | --- |
| 4001 | 已被新连接顶替（superseded） |
| 4002 | 致命错误，按 `error.code` 处理，不应重连 |
| 4003 | 授权已撤销（revoked） |

---

## 3. 客户端 → 服务端消息

| type | 角色 | 字段 | 说明 |
| --- | --- | --- | --- |
| `desktop.hello` | 桌面 | `protocolVersion` `deviceId` `deviceToken` `clientVersion` `deviceName` | 首次握手；失败即为致命错误 |
| `desktop.pair.request` | 桌面 | — | 申请一次性绑定码；会使该设备旧绑定码失效 |
| `desktop.state` | 桌面 | `state` | 上报播放状态（唯一事实来源） |
| `desktop.command.result` | 桌面 | `result` | 指令真实执行结果 |
| `desktop.command.timing` | 桌面 | `commandId` `execMs` `changeMs` | 指令本地耗时（诊断用） |
| `desktop.revoke` | 桌面 | `bindingId` | 撤销某移动端授权 |
| `desktop.bindings.list` | 桌面 | — | 查询已绑定移动端列表 |
| `desktop.cover` | 桌面 | `coverId` `mimeType` `data`(base64) | 上传封面，服务端按内容寻址去重 |
| `mobile.bind` | 移动 | `protocolVersion` `pairingCode` `clientName` | 扫码绑定 |
| `mobile.hello` | 移动 | `protocolVersion` `bindingToken` | 恢复会话 |
| `mobile.command` | 移动 | `command` | 下发控制指令 |
| `mobile.unbind` | 移动 | — | 主动解绑 |
| `mobile.state.request` | 移动 | — | 请求立即同步状态 |
| `pong` | 双方 | `ts` | 心跳响应 |

### 3.1 `playbackState` 结构

```json
{
  "status": "playing",
  "player": { "id": "cloudmusic", "name": "网易云音乐" },
  "track": {
    "title": "杀死一只知更鸟",
    "artist": "8bite",
    "album": null,
    "coverId": "47d2613aeaa806d828ea13f4cc06a258"
  },
  "volume": 65,
  "muted": false,
  "position": null,
  "duration": null,
  "capabilities": {
    "playPause": true, "previous": true, "next": true,
    "seek": false, "playMode": false, "playerVolume": false,
    "cover": true, "metadata": true, "album": false
  },
  "updatedAt": 1796658123456,
  "seq": 42
}
```

约束：

| 字段 | 规则 |
| --- | --- |
| `status` | `playing` \| `paused` \| `idle` |
| `player` | 对象或 `null`；`id`/`name` 非空且 ≤64 |
| `track` | 对象或 `null`；`title` 非空 ≤512；`artist` ≤512；`album`/`coverId` 可为 `null` |
| `volume` | 0–100 整数（系统主音量） |
| `muted` | 系统静音，布尔 |
| `playerVolume` | 可选，0–100 整数或 `null`。当前仅在 `player.id=cloudmusic` 且 `capabilities.playerVolume=true` 时提供 Windows 应用混音器读数 |
| `playerMuted` | 可选，布尔或 `null`。应用会话的静音状态，只读，随有效的 `playerVolume` 提供 |
| `position` / `duration` | 秒数或 `null`。读取进度独立于 `capabilities.seek`。仅在 `duration > 0` 且 `0 ≤ position ≤ duration` 时成对展示。仅当 `capabilities.seek=true` 且 `seekToken` 有效时允许操作。 |
| `seekToken` | 可选，32 位小写十六进制字符串。由桌面端为当前播放会话、曲目和时长生成，换歌或播放器变更时失效。它只用于匹配拖动目标，不能替代绑定授权。 |
| `queue` | 可选的网易云队列摘要，见 3.5。缺省或 `null` 时无法读取队列或点歌。无需增加 `capabilities` 字段，协议版本仍为 1 |
| `capabilities` | 原 9 个键必须齐全且为布尔；可选 `repeatMode` / `shuffle` / `exclusivePlayMode` 为布尔，缺省按不支持处理 |
| `repeatMode` | 可选 `off` / `one` / `all` / `null`；真实循环状态，缺省表示未知 |
| `shuffleEnabled` | 可选布尔或 `null`；真实随机状态，缺省表示未知 |
| `updatedAt` | 桌面端生成该快照的 Unix 毫秒 |
| `seq` | 非负整数，递增 |
| `sleepTimerRemainingSec` | 定时暂停剩余秒数；未设定为 `null`（旧客户端缺省按 `null` 处理） |
| `sleepTimerCanExtend` | 可选布尔；`true` 才显示延长入口，旧客户端缺省按不支持延长处理 |

### 3.2 `command` 结构

```json
{ "commandId": "3f2a...", "name": "setVolume", "volume": 40, "issuedAt": 1796658123456 }
```

| 指令 | 参数 | 说明 |
| --- | --- | --- |
| `playPause` | — | 切换播放/暂停；跟随系统保留媒体键兼容路径，固定播放器则向指定会话发送精确播放/暂停 |
| `play` | — | **精确播放**（SMTC `TryPlayAsync`）；播放中重复下发保持播放 |
| `pause` | — | **精确暂停**（SMTC `TryPauseAsync`）；暂停中重复下发保持暂停 |
| `next` / `previous` | — | 切歌 |
| `setRepeatMode` | `repeatMode` 为 `off` / `one` / `all` | 精确设置不循环 / 单曲循环 / 列表循环；仅能力启用且状态可读时提供 |
| `setShuffle` | `shuffleEnabled` 布尔 | 精确设置随机播放；仅能力启用且状态可读时提供 |
| `seek` | `position` 为 0–86400 整数秒，`seekToken` 为拖动开始时的曲目标识 | 目标必须小于当前时长。手机只发一次，超时不重试。成功需要指令结果和同一曲目的实际进度。 |
| `getQueue` | `queueToken` 与 `queueOffset` | 读取当前队列的一页，允许只读队列 |
| `playQueueItem` | `queueToken` 与 `queueItemId` | 从同一版队列中指定一首歌，要求 `queue.canPlay=true` |
| `insertQueueItem` | `queueToken` 与 `queueItemId` | 实验性单次插播，要求 `queue.canPlay=true` 且 `queue.canInsert=true`。会唤起网易云，可能改变队列次序 |
| `setVolume` | `volume` 0–100 整数 | 系统主音量 |
| `setPlayerVolume` | `volume` 0–100 整数 | 调整网易云音乐在 Windows 混音器中的音量。写入后读回确认。会话缺失、共享或无法唯一确定时拒绝，绝不回退至系统音量 |
| `toggleMute` | — | 切换系统静音 |
| `setSleepTimer` | `minutes` 1–180 整数 | 定时暂停；计时在桌面端，手机断网仍生效 |
| `extendSleepTimer` | `minutes` 1–180 整数 | 从电脑端现有截止时间增加时长；没有活动定时、已到期或延长后剩余超过 180 分钟则拒绝，不重置原定时 |
| `cancelSleepTimer` | — | 取消定时暂停 |

> 当 `capabilities.exclusivePlayMode=true` 时，必须同时支持播放模式、循环与随机，且两个读数均有效。顺序、单曲、列表分别上报 `off`、`one`、`all` 并将 `shuffleEnabled` 设为 false。随机上报 `off` 和 true。选择顺序时还需确认随机已关闭。其他播放器保留循环和随机各自独立的含义。
>
> 网易云 3.1.45 的进度由桌面端读取真实播放栏的已播宽度比例，结合本机 `playingList` 中曲名和歌手匹配且时长无歧义的条目换算。读数受像素取整和采样间隔影响。播放中需观察到变化，连续约 3 秒不动、来源变动或无法核对时停止提供旧值。手机端不自行累加时间。

> 当前只在 Windows 网易云 3.1.45.205680、3.1.46.205697 启用进度拖动。先核对进程、曲目、窗口层级和目标位置实际命中的播放进度控件，再向该控件所在的渲染窗口发送短拖动。最小化时临时恢复内部绘图尺寸，结束后还原，不移动系统鼠标。后台拖动期间临时禁用已核实的渲染子窗口，释放后恢复。按下后的 40 毫秒内，若该子窗口获得前台，核对原窗口、进程和线程后尝试归还。观察到用户切换到其他应用即停止干预。系统可能短暂转移焦点或拒绝归还。仅改变预览值、读数停滞或无法区分自然播放时不确认跳转。旧端缺少标识时保持只读。

> 网易云 3.1.45 缺少原生模式支持时，客户端只调用该播放器可识别的播放栏按钮。窗口被遮挡、最小化或收进托盘时，客户端通过 Windows 无障碍接口调用模式控件的默认操作，无需激活播放器。无法唯一定位播放栏或两个接口读数不一致时，隐藏模式入口。最多前进三次，每步重新确认同一播放器、窗口、模式及预期顺序。遇到不一致即停止，结果可能停在中间模式，以重新读取的快照为准。
>
> 手机端共用一条音量滑杆，切换目标本身不下发指令。旧客户端或没有有效应用读数时，手机端只显示系统音量。桌面端在默认输出设备上匹配 `cloudmusic.exe` 的独立会话，手机不能指定 PID 或音频设备。应用音量指令不改变静音状态，也不控制网易云内部的音量滑块。
> 移动端界面按当前状态下发 `pause` / `play`，不使用 `playPause`。
> 跟随系统的 `playPause` 保留原兼容行为（历史耗时见 TESTING 1.15）。固定目标的 `next` / `previous` 也使用指定会话，不向其他播放器回退。
> 定时相关命令等待匹配的 `command.result`，倒计时仍只展示桌面端上报值。活动期间约每秒上报，网络发送与本机截止执行分开。

- `commandId` 非空、≤64。服务端按 `deviceId + commandId` 去重，另一绑定不能复用同一电脑上已受理的指令 ID。
- `issuedAt` 必须为正整数毫秒；与服务端时钟偏差超过 **30 秒** 即拒绝（防重放）。

### 3.3 `commandResult` 结构

```json
{ "commandId": "3f2a...", "ok": true, "error": null, "executedAt": 1796658123600 }
```

`error` 允许缺省、`null` 或字符串（桌面端成功时序列化为 `null`）。
`ok=false` 时移动端会清除等待态并展示 `error`，**不会**伪造状态变化。

只有成功的 `getQueue` 回执必须附带 `queue` 分页对象，结构见 3.5。其余回执均省略该字段，包括读取失败和点歌成功。

### 3.4 `command.timing` 分段耗时（诊断）

Node 服务端收到实际状态变化、桌面端本地耗时和执行结果后，向发起指令的绑定下发一次分段耗时。

```json
{
  "type": "command.timing",
  "timing": {
    "commandId": "3f2a...",
    "relayMs": 1,
    "resultMs": 3,
    "stateMs": 39,
    "execMs": 2,
    "changeMs": 35
  }
}
```

| 字段 | 含义 |
| --- | --- |
| `relayMs` | 服务端收到指令 → 转发给桌面端 |
| `resultMs` | 服务端收到指令 → 收到执行结果 |
| `stateMs` | 服务端收到指令 → 首个**内容确实变化**的状态到达 |
| `execMs` | 桌面端播放器接口调用耗时（本机测量） |
| `changeMs` | 桌面端收到指令 → 首次检测到状态变化（事件或轮询，先到先记） |

**这些字段全是各自设备的本地耗时，不能相互相减求「绝对时间」**：
手机、电脑、服务器时钟不同，跨设备相减会得到负数或虚高值。
手机端总耗时由客户端自己测量，`手机网络 ≈ total − stateMs`。

无状态变化的指令不会收到该消息（避免把「没变化」误算成延迟）；
Node 服务端通常保留 15 秒，`playQueueItem` 和 `insertQueueItem` 延长至 25 秒，超时丢弃。`getQueue` 属于只读请求，不参与状态变化计时。

### 3.5 网易云播放队列与点歌

#### 队列摘要与权限

桌面端能将唯一的网易云播放会话及当前曲目与本机队列对应时，在 `desktop.state.state.queue` 提供摘要。中继通过 `state.update` 同步同一份摘要，快照中不附加曲目列表。

```json
{ "token": "0123456789abcdef0123456789abcdef", "currentId": "101", "currentIndex": 0, "total": 2, "canPlay": true, "canInsert": true }
```

| 字段 | 约束 |
| --- | --- |
| `token` | 32 位小写十六进制字符串，标识播放会话及有序队列版本。仅切歌或暂停可沿用版本。会话、队列内容、显示顺序或已有随机顺序变化后必须重新读取 |
| `currentId` | 当前曲目 ID。与 `queueItemId`、列表项 `id` 一样，使用 1–19 位无前导零的正整数字符串，禁止转为 JavaScript 数值 |
| `total` | 队列总曲数，1–10000 的整数 |
| `currentIndex` | 当前曲目从零开始的整数下标，小于 `total`。所在页偏移量为 `Math.floor(currentIndex / 30) * 30` |
| `canPlay` | 布尔值。为 `false` 时仍可翻页。桌面端要求有其他曲目、版本与窗口结构受支持、主窗和渲染控件可用。支持网易云主窗在前台、被其他应用遮挡、最小化及隐藏窗口。遇到同进程弹窗或异常焦点时只读 |
| `canInsert` | 可选布尔值。缺省或为 `false` 时禁用插播。仅在 `canPlay` 同时为 `true` 时显示入口，普通点歌不需要此字段 |
| `canPreview` | 可选布尔值。只有与 `canPlay` 同时为 `true` 时，手机才可请求提前展开和滚动电脑队列。旧版默认关闭 |

三项命令都要求已鉴权、未撤销的手机绑定和在线的对应电脑。版本标识仅用于防止操作过时的队列，不能替代授权。只接收表 3.2 指定的参数及通用的 `commandId`、`name`、`issuedAt`。手机不能通过此接口提交链接、文件路径、按键、坐标或指定其他设备。

#### 浏览时提前定位

手机打开列表时发送当前曲序号。短滑停稳约 160 毫秒后更新，持续翻页约每 320 毫秒更新，手机端两次提示至少间隔 260 毫秒。一般取可见区域中间的实际行，滚到首尾边界时取第一行或最后一行。独立消息示例如下。

```json
{ "type": "mobile.queue.preview", "queueToken": "0123456789abcdef0123456789abcdef", "index": 405, "issuedAt": 1798550400000 }
```

- 绑定必须有效，电脑在线。只接受上述字段。`index` 是从零开始且小于总数的整数，`null` 表示结束此次预定位。每个手机连接的非空请求至少间隔 180 毫秒，时钟偏差超过 3 秒、版本失效或能力不足均丢弃。只允许最近一次预定位的连接释放对应版本。
- 中继向该电脑发送 `queue.preview`，保留 `queueToken` 和 `index`，用中继时间加 3 秒的 `deadline` 代替 `issuedAt`。云端另带当前桌面连接的 `epoch`。没有指令编号、排队重传、执行回执或持久化收据。`getQueue` 仍只读。
- 桌面先核对原曲高亮，只滚动队列。新位置覆盖旧位置。关闭列表、页面隐藏、撤销、断连或空闲 9 秒时清理预定位，只收起本次打开的列表。已经接管面板的点歌仍由原指令的取消和超时机制管理。
- 真实点歌始终使用独立的 `playQueueItem` 和歌曲 ID。点击前重新核对原曲、实时会话、完整顺序、窗口、可见行与封面位置。没有可复用的预定位时走正常路线。点击后并行采样进度和回读高亮。核对新曲期间，丢弃明显超过派发后可播放时间的旧进度帧，保留双倍速及 1 秒显示误差。不据时钟推算进度或直接确认成功。

#### 分页与回执

- `queueToken` 必须匹配当前摘要的 `token`。`queueOffset` 必须是从零开始、严格小于 `total` 的 30 的整数倍。
- 成功的 `result.queue` 包含 `token`、`offset`、`total` 和 `items`。前三者必须与请求及最新摘要匹配。条目按播放队列顺序排列，数量严格等于 `min(30, total - offset)`。
- 每项包含 `id`、`title`、`artist`、`album`、`duration`。页内 ID 唯一。三个文本字段各为 1–256 个 UTF-16 代码单元，不能全为空白。`duration` 为大于 0 且不超过 86400 的有限秒数，允许小数。
- 当前曲目在该页时，`items[currentIndex - offset].id` 必须等于 `currentId`。不在该页时，该 ID 不能出现在本页。切换版本或断线时丢弃旧页及在途读取，重新打开时以最新摘要为准。

#### 执行与确认

1. 中继先检查摘要。摘要缺失、版本不匹配、偏移量越界或请求点播只读队列时，直接返回对应 `commandId` 的 `command.result`，其中 `ok=false`，不下发到电脑。格式不符按 `INVALID_COMMAND` 处理。
2. 桌面端重新读取会话和有序队列。目标须在本版队列中、可唯一识别，且与当前曲目不同。两种点歌互斥，派发后无法确认时均不重发，不切换通道补点。
3. 普通点歌保持队列版本。顺序播放和列表循环下，若目标标题唯一、在显示顺序中紧邻原曲且会话支持对应操作，直接请求上一首或下一首。其余情况沿用 Win32 网易云 3.1.45.205680、3.1.46.205697 的队列面板定位。面板路径按可见行定位唯一连续区间、核对封面命中和焦点，读回目标高亮，只收起本次打开的面板。
4. 插播仅在手机显式选择一次后发送。桌面端限已验证的 3.1.46.205697，要求标题唯一，正在运行的程序与本机 Orpheus 注册一致。只从重新核实的本地条目生成固定播放参数。此操作会唤起主窗、把目标移到原曲之后，可能重排随机顺序。允许队列不变或恰好一次换版，换版后逐项核对除目标移动外的全部内容及顺序。
5. 各路径都要求同一会话、目标 ID、匹配的曲目信息、时长和同一播放进度标识，两次播放中的实际进度须推进至少 0.5 秒，最终再核对会话和队列。直达路径不依赖面板高亮，改用唯一标题、系统媒体会话与网易云播放栏交叉确认。
6. 手机用 `commandId` 匹配回执。读取等待最多 8 秒，点歌最多 25 秒。须收到成功回执及目标 ID、有效版本且 `status=playing` 的实时快照，顺序不限。短暂缺摘要时保留列表和等待态，清除高亮、禁止点选。仅插播允许一次同总数的新版本，期间当前项只能是原曲或目标，换版清空旧分页并重新读取。其他换版、切换播放器、断线或撤销会终止等待。不预先切换封面、曲名或高亮。
7. 中继只接受对应设备、原桌面连接或云端连接代次、同一指令的回执。队列页仅发给发起请求的有效绑定，不广播给其他绑定。云端沿用 5 秒的开始执行期限，允许随后回传确认结果。休眠期间凭持久化请求摘要关联队列页，成功页只标记已消费，不将歌曲列表写入收据或 WebSocket 附件。再次读取须使用新的 `commandId`。

---

## 4. 服务端 → 客户端消息

| type | 目标 | 字段 | 说明 |
| --- | --- | --- | --- |
| `hello.ack` | 双方 | `role` `serverTime` `heartbeatIntervalMs` | 握手成功 |
| `pair.offer` | 桌面 | `pairingCode` `pairingUrl` `expiresAt` | 绑定码与二维码 URL |
| `bind.success` | 移动 | `bindingToken` `bindingId` `deviceId` `deviceName` | 绑定成功，长期凭证仅此一次下发 |
| `state.update` | 移动 | `state` | 转发桌面端上报的真实状态 |
| `command.relay` | 桌面 | `command` | 转发的控制指令 |
| `command.dispatched` | 移动 | `commandId` | 指令已送达桌面端（**不代表已执行**） |
| `command.result` | 移动 | `result` | 桌面端真实执行结果，或中继对过期队列等请求的明确拒绝 |
| `command.timing` | 移动 | `timing` | 指令分段耗时（诊断用，界面忽略） |
| `state.request` | 桌面 | — | 要求立即读取并上报状态 |
| `presence.update` | 移动 | `deviceId` `online` | 电脑在线状态变化 |
| `bindings.list` | 桌面 | `bindings[]` | 已绑定移动端列表（≤100 条） |
| `revoked` | 移动 | `reason` | 授权被撤销，应清除本地凭证 |
| `ping` | 双方 | `ts` | 心跳 |
| `error` | 双方 | `code` `message` `fatal` | 错误；`fatal=true` 后连接关闭 |

`bindings[]` 条目：`{ bindingId, clientName, boundAt, lastSeenAt, connected }`。

---

## 5. 错误码

| code | 触发场景 | fatal |
| --- | --- | --- |
| `PROTOCOL_MISMATCH` | 协议版本不一致（校验层拒绝） | 视调用方 |
| `INVALID_TOKEN` | 设备令牌/绑定令牌无效、设备未注册 | 是 |
| `PAIRING_EXPIRED` | 绑定码过期（默认 5 分钟） | 是 |
| `PAIRING_CONSUMED` | 绑定码已被使用 | 是 |
| `BINDING_REVOKED` | 授权已撤销（含解绑前建立的旧连接） | 是 |
| `DEVICE_OFFLINE` | 目标电脑离线 | 否 |
| `INVALID_COMMAND` | 消息结构非法、未知指令、重复指令、非法参数 | 否 |
| `COMMAND_EXPIRED` | `issuedAt` 超出 30 秒窗口，或云端重复请求尚未确认的指令、已消费的队列页 | 否 |
| `RATE_LIMITED` | 超过每绑定 10 次/秒（突发 20） | 否 |
| `NOT_AUTHENTICATED` | 未握手就发送业务消息 | 是 |
| `INTERNAL_ERROR` | 服务端内部异常 | 否 |

---

## 6. 服务端状态语义

| 项 | 行为 |
| --- | --- |
| 状态缓存 | 每设备仅保留最近一帧（内存），不落库 |
| `seq` 去重 | 丢弃 `seq` **更小** 的快照；`seq` 相同但内容变化必须转发 |
| 重连重置 | 桌面端重新握手成功后清空该设备缓存，使重启后 `seq` 从 0 开始仍可上报 |
| 状态请求 | 移动端 `mobile.state.request` → 服务端向桌面端发 `state.request` → 桌面端读取实机后上报 |
| 指令路径 | 移动端 → 服务端（鉴权/白名单/防重放/限流）→ 桌面端执行 → 结果 + 真实状态回传 |
| 解绑 | 撤销后立即断开该绑定连接并拒绝后续指令，即使连接在撤销前已建立 |
| 绑定码 | 一次性、5 分钟；同一设备重新申请时旧码立即失效 |
| 封面 | 内容寻址（`coverId` 为哈希），重复上传幂等，按写入时间保留最近 N 条 |

---

## 7. 调用示例

### 7.1 桌面端首次连接

```jsonc
// →
{ "type": "desktop.hello", "protocolVersion": 1, "deviceId": "dev_x", "deviceToken": "…",
  "clientVersion": "0.1.0", "deviceName": "EXAMPLE-PC" }
// ←
{ "type": "hello.ack", "role": "desktop", "serverTime": 1796658123456, "heartbeatIntervalMs": 25000 }
```

### 7.2 手机绑定

```jsonc
// →
{ "type": "mobile.bind", "protocolVersion": 1, "pairingCode": "AUPXQFLW98GTAJWPEN", "clientName": "iPhone" }
// ←
{ "type": "bind.success", "bindingToken": "…", "bindingId": "bnd_…", "deviceId": "dev_x", "deviceName": "EXAMPLE-PC" }
{ "type": "state.update", "state": { … } }
{ "type": "presence.update", "deviceId": "dev_x", "online": true }
```

### 7.3 控制并确认

```jsonc
// → 手机
{ "type": "mobile.command", "command": { "commandId": "c1", "name": "pause", "issuedAt": 1796658123456 } }
// ← 手机：已送达
{ "type": "command.dispatched", "commandId": "c1" }
// ← 桌面：执行结果
{ "type": "desktop.command.result", "result": { "commandId": "c1", "ok": true, "error": null, "executedAt": 1796658123500 } }
// ← 手机：真实状态（唯一可据此更新界面的消息）
{ "type": "state.update", "state": { "status": "paused", … } }
```

> 客户端界面**只能**依据 `state.update` 更新当前播放数据。普通控制的回执用于等待态、确认与错误提示。读取队列时，`command.result` 还提供列表内容，当前播放项始终由真实快照决定。

### 7.4 读取队列并点歌

假设已收到 3.5 中的队列摘要。下面省略 `command.dispatched` 与中继转发步骤，时间戳仅用于演示。

```jsonc
// 手机发起读取
{ "type": "mobile.command", "command": {
  "commandId": "read-1", "name": "getQueue", "issuedAt": 1796658123456,
  "queueToken": "0123456789abcdef0123456789abcdef", "queueOffset": 0
} }
// 手机收到当前页
{ "type": "command.result", "result": {
  "commandId": "read-1", "ok": true, "executedAt": 1796658123500,
  "queue": { "token": "0123456789abcdef0123456789abcdef", "offset": 0, "total": 2, "items": [
    { "id": "101", "title": "曲目一", "artist": "歌手甲", "album": "专辑甲", "duration": 180.25 },
    { "id": "102", "title": "曲目二", "artist": "歌手乙", "album": "专辑乙", "duration": 190 }
  ] }
} }
// 手机选择第二首
{ "type": "mobile.command", "command": {
  "commandId": "play-1", "name": "playQueueItem", "issuedAt": 1796658124000,
  "queueToken": "0123456789abcdef0123456789abcdef", "queueItemId": "102"
} }
// 手机还需核对 state.update 中的版本、currentId 和 status
{ "type": "command.result", "result": { "commandId": "play-1", "ok": true, "executedAt": 1796658127000 } }
```
