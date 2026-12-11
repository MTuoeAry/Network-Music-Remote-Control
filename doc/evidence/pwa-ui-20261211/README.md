# 手机 PWA UI 检查与截图（2026-12-11）

`codex/pwa-ui` 分支，UI 源提交 `e3a007c`。所有者随后授权上线，已部署至 `music.orangestar.asia`，Worker `ca6353b8-084d-463e-9886-2b67f9dc3d50`。**未修改正式配置或用户授权**。[正式资源核对结果](production-deployment.json)；下方截图均保留本地隔离验收的来源说明，不冒充线上播放数据。

## 范围与自主设计决策

- 绑定首页：沿用桌面的绿色声波 Logo，顶部品牌、设备连接示意、简短用途、等宽主次操作；替代原居中长教程。
- 扫码：返回导航、比例固定的圆角取景区与四角提示；相机暂停/失败时把重开操作放进取景区，不保留空黑框。相册与手动码入口等宽；失败提示有线性图标。
- 手动绑定/等待确认/撤销/恢复连接：统一导航、字号与状态呈现；提交请求与收到电脑确认提示分开；等待时隐藏无关输入操作。保留手动输入、粘贴、扫码和返回。
- 播放页：保留原封面/曲目/控制布局；统一双主题和绿色，改善弱文字可读性、状态长文案、占位图标、44px 触控与小屏解绑/定时排版。无快照、无会话与缺曲目信息分别描述。
- 当前手机端没有独立“设置页”；现有偏好和管理入口为定时自定义、主屏幕提示、解绑确认，本轮逐项检查，未新增设置入口。
- 统一 CSS 变量、`ui.ts` 呈现组件和 SVG 图标；品牌图直接复用桌面资产。按正常文档流滚动，动态视口/四边 Safe Area，保留系统字体和页面缩放。无新增运行依赖。

## 证据边界

图片来自实际 Edge 移动视口渲染，**不是概念图**。`check-pwa-ui.mjs` 加载真实 `view.ts` / `scanner.ts` / CSS，在只监听本机的临时 HTTP 服务中提供明确的隔离状态。歌曲、封面、核对码、相机画面均为标有测试性质的验收素材，**不代表实时播放器或线上状态**，从未进入产品运行数据。

完整入口的扫码与控制回归另外使用实际构建产物、隔离内存服务和 WebSocket；相册识别使用真实生成的二维码及原有 jsQR 解码链路。摄像头状态由拒绝/延迟权限与 Canvas MediaStream 模拟，没有用电脑相机冒充 iPhone。

## 主要页面与状态

| 页面 / 状态 | 深色 | 浅色 |
| --- | --- | --- |
| 绑定首页 | [查看](onboarding-dark.png) | [查看](onboarding-light.png) |
| 手动输入 | [查看](manual-dark.png) | [查看](manual-light.png) |
| 绑定失败 / 主屏幕提示 | [查看](manual-error-dark.png) | [查看](manual-error-light.png) |
| 正在提交 | [查看](submitting-dark.png) | [查看](submitting-light.png) |
| 等待电脑确认 | [查看](pending-dark.png) | [查看](pending-light.png) |
| 初始连接 | [查看](loading-dark.png) | [查看](loading-light.png) |
| 恢复连接失败 / 自动重试 | [查看](recovery-dark.png) | [查看](recovery-light.png) |
| 授权失效 | [查看](revoked-dark.png) | [查看](revoked-light.png) |
| 相机初始化 | [查看](scanner-starting-dark.png) | [查看](scanner-starting-light.png) |
| 实时取景（模拟帧） | [查看](scanner-active-dark.png) | [查看](scanner-active-light.png) |
| 相机暂停 | [查看](scanner-paused-dark.png) | [查看](scanner-paused-light.png) |
| 相机权限拒绝 | [查看](scanner-denied-dark.png) | [查看](scanner-denied-light.png) |
| 无可用相机 | [查看](scanner-unavailable-dark.png) | [查看](scanner-unavailable-light.png) |
| 相机故障 | [查看](scanner-error-dark.png) | [查看](scanner-error-light.png) |
| 图片识别失败 | [查看](scanner-image-error-dark.png) | [查看](scanner-image-error-light.png) |
| 音乐控制 | [查看](player-dark.png) | [查看](player-light.png) |
| 电脑离线 | [查看](offline-dark.png) | [查看](offline-light.png) |
| 重连 | [查看](reconnecting-dark.png) | [查看](reconnecting-light.png) |
| 缺曲目信息 | [查看](empty-dark.png) | [查看](empty-light.png) |
| 尚无快照 | [查看](no-state-dark.png) | [查看](no-state-light.png) |
| 无播放会话 | [查看](no-session-dark.png) | [查看](no-session-light.png) |
| 自定义定时 | [查看](timer-custom-dark.png) | [查看](timer-custom-light.png) |
| 定时输入错误 | [查看](timer-invalid-dark.png) | [查看](timer-invalid-light.png) |
| 活动计时 / 延长 | [查看](timer-active-dark.png) | [查看](timer-active-light.png) |
| 已有模式能力分支 | [查看](modes-dark.png) | [查看](modes-light.png) |
| 指令等待确认 | [查看](command-pending-dark.png) | [查看](command-pending-light.png) |
| 指令错误 | [查看](command-error-dark.png) | [查看](command-error-light.png) |
| 添加主屏幕提示 | [查看](install-hint-dark.png) | [查看](install-hint-light.png) |
| 解绑确认 | [查看](unbind-dark.png) | [查看](unbind-light.png) |
| 超长文字 | [查看](long-text-dark.png) | [查看](long-text-light.png) |
| 无缓存错误页（实际 SW 响应） | [查看](shell/uncached-timeout-dark.png) | [查看](shell/uncached-timeout-light.png) |

其余截图文件名包含 `320x568`、`360x640`、`430x932`、`844x390`；另见 [缩短视口并聚焦输入框](manual-keyboard-height.png) 与 [注入安全区尺寸](onboarding-safe-area.png)。小屏或横屏内容可纵向滚动，不以压缩触控目标强行塞满一屏。

## 自动检查与人工查看

- `node tools/check-pwa-ui.mjs`：126 个主题/尺寸/状态布局组合；检查横向溢出与可见操作高度；实际触发导航、手动码、相机重开、错误图片解码、输入焦点保持；补查安全区与减弱动效。结果见 [results.json](results.json)。
- Node 22 下 `tools/check-scanner.mjs`：4 项通过；相机权限等待中离开后释放 Track、拒绝权限、外站二维码拒绝、真实二维码图片绑定/保存。
- Node 22 下 `tools/check-partial-render.mjs`：11 项通过；状态/封面节点复用、焦点、音量拖动、定时设置/延长/边界、循环/随机能力与真实确认、离线禁用、撤销等。
- `tools/check-cloud-auth-recovery.mjs`：6 项通过；旧授权与 HttpOnly 会话恢复、失败保留授权等。
- `tools/check-shell-timeout.mjs`：11 项通过；HTML/JS/CSS 一致缓存、约 2 秒回退、硬超时、无缓存重试、凭证保留、API/manifest 不缓存；[记录](shell/results.json)。
- 手机前端的本地及 cloud 模式均通过 TypeScript 检查与 Vite 构建。未以构建成功替代视觉检查。
- 实际查看了两种主题的首页、扫码各状态、手动输入/错误、等待确认、恢复/撤销、播放/离线、定时、解绑；补查最窄屏、横屏、输入聚焦与安全区。检查后修正了过小的定时/模式控件，以及图片错误反馈。

## iPhone 仍需真机确认

1. Safari 与原主屏幕图标的实际刘海/灵动岛及 Home Indicator 留边。
2. 系统相机授权弹窗、拒绝后的设置恢复、后台再打开相机及真实对焦识别。
3. 系统相册选择器、键盘弹起/收起/粘贴、页面缩放时的可达性。
4. 部署后旧主屏幕授权与缓存自然更新；不用为了换 UI 解绑或重新添加图标。

这些 WebKit/系统行为未用 Chromium 视口模拟冒充验证；本轮没有发现未解决的本地显示错误，但也没有把真机项标为通过。
