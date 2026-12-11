# Orange Remote 官网 · 开发交接

> **交接时间**：2026-12-12。官网开发进行到「工程骨架 + 五个页面 + 设计系统」已完成，
> 在做最后一轮视觉复查时所有者要求暂停，改由下一个 Agent 继续。
> 本文档记录已完成的内容、关键决策、已验证项、待办与坑，**接手前请先读完第 3、4 节**。

---

## 0. 一分钟了解

- **任务来源**：所有者用 Gemini 做了一份高保真原型
  `C:\Users\EXAMPLE\Downloads\orange_remote_windows.html`（3626 行、360 KB、含大量 Base64 图片），
  满意其视觉方向后要求进入工程化开发。**原型只是视觉参考，不是最终代码。**
- **官网定位**：介绍软件、展示功能、提供下载与手机入口、使用指南、更新日志、隐私说明。
  个人 + 少量朋友使用，**不做商业化、不追求增长**。
- **当前进度**：Astro 工程已建好，五个页面都能构建并通过检查，截图与交互都验证过。
  **尚未部署**，也没有改动任何现有应用代码。
- **最重要的两条纪律**：
  1. 官网只能宣传**已交付、已验证**的能力，读不到的能力直接不写；
  2. **不要为了让官网好看而修改 Orange Remote 的业务功能，也不要新增软件功能。**

---

## 1. 现状

### 1.1 工程

- 位置：`H:\Network-Music-Remote-Control\site`（仓库根目录下的独立目录）。
- 技术栈：**Astro 7.5.0 + TypeScript**，纯静态输出，产物 `site/dist/`。
- **没有并入根目录的 npm workspaces**（根 `package.json` 的 `workspaces` 未改动），
  这样装官网依赖不会影响 `apps/*`、`packages/*` 的构建与锁文件。
- 已实现页面：`/`、`/download`、`/guide`、`/changelog`、`/privacy`。
- 截图检查脚本：`tools/shot-site.mjs`（放在仓库根目录，复用根目录已有的 `puppeteer-core`）。

### 1.2 已验证（实际执行过）

| 项 | 结果 |
| --- | --- |
| `npx astro build` | 5 个页面全部生成，无报错 |
| `npx astro check` | 0 error / 0 warning / 0 hint（33 个文件） |
| 横向溢出 | 1440 / 1120 / 820 / 390 / 320 五种视口、五个页面，**均无横向溢出** |
| 演示交互 | 见下表，**无控制台报错** |
| 产物外部依赖 | 只有 `https://music.orangestar.asia`（真实产品入口），**无第三方 CDN、无在线字体** |
| 产物内嵌资源 | **无 Base64 图片** |
| 产物体积 | `dist/` 约 170 KB |

演示交互的自动化核对（Edge 无头，1440 视口，逐项读取两端 DOM）：

- 点「下一首」→ 电脑端与手机端标题同时变为《雨窗微光》，页面氛围色同步切换；
- 点「播放/暂停」→ 电脑端状态由「正在播放」变为「已暂停」；
- 点「静音」→ 电脑端显示「已静音」；
- 拖动音量到 30 → 两端同时变为 30；
- 在「睡前定时暂停」控制台选 15 分钟 → 手机端与电脑端同时显示 `15:00 后暂停`，
  控制台显示倒计时，手机端按钮组切换为「再加 10 分钟 / 取消」；
- 点「再加 10 分钟」→ 两端变为 `25:00`；
- 切到「扫码绑定」视图 → 电脑端内容区切换成功；
- 点「取消」→ 两端恢复「未开启」。

页面高度（`document.body.scrollHeight`）：桌面 5079、笔记本 5551、平板 6438、手机 6663、小屏手机 7142。

### 1.3 未验证 / 未做

- **没有在真机浏览器上看过**（尤其 iPhone Safari），只用了 Edge 无头截图。
- 没有跑 Lighthouse、没有做自动化无障碍检查。
- **没有部署**，也还没有和所有者确认部署到哪里。
- 设备演示里的曲目、歌手、封面仍是**虚构示例数据**（已明确标注为演示）。

---

## 2. 需求里被截断的部分

所有者原始需求第六节列到第 8 条就断了，原文结尾是：

```
8. 为未来新增功能介绍 @"C:/Users/EXAMPLE/Downloads/orange_remote_windows.html"
```

第 8 条之后的内容没有传过来。**接手第一件事建议先向所有者确认第 8 条的完整要求**，
其余七条（拆分单文件、集中设计系统、组件化、数据与页面分离、Markdown/结构化数据管理内容、
资源独立不内嵌 Base64、避免不稳定 CDN）都已按要求实现。

---

## 3. 关键决策与理由（改动前请先理解）

### 3.1 下载页不提供公开下载直链

真实约束（截至 2026-12-11）：

- 发布仓库 `MTuoeAry/Network-Music-Remote-Control` 是**私有仓库**；
- 云端下载接口 `/api/desktop/update`、`/api/desktop/update/download` 都要过设备鉴权
  （`apps/cloud/src/updates.ts` 里先请求 `/api/internal/device-auth`，401/403 直接拒绝）；
- 每台电脑必须使用**单独签发**的 `*.device.json` 设备授权文件。

所以官网**没有**公开下载按钮，而是如实说明「安装包与授权文件由维护者私下提供」，
并给出真实的大小与 SHA-256 供校验。**不要因为「官网应该能下载」就去造一个链接或改后端鉴权。**

预留了扩展点：`src/data/download.ts` 里的 `release.installerUrl` 为 `null`。
以后如果开放公开下载，把它填成真实地址即可，模板会自动从「索取说明」切换成「下载按钮」，
不需要改任何模板代码。

### 3.2 设备演示用真实产品界面，官网用暖白视觉

原型里两端设备是浅色卡片，与真实产品不符。真实产品两端都是**深色 + 绿色强调**：

- 手机端：`#101411` 背景、`#63D69D` 强调（`apps/web/src/styles.css`、`doc/DESIGN.md`）；
- 桌面端：`#111613` 背景、`#63D69D` 强调（`apps/desktop/Theme/Tokens.xaml`、`doc/DESKTOP_UI.md`）。

现在的做法是：**官网页面保持暖白纸面 + 绿色品牌色，设备内部按真实深色界面还原**。
这样既保留了所有者认可的视觉方向，又不会让人以为软件界面是浅色的。

### 3.3 品牌标识用真实产品标识

原型用的是「橙色圆点 + 两道绿色弧线」，与产品实际图标不一致。
官网统一使用产品真实的**三段声波**标识（`apps/web/public/brand.svg` 与
`apps/desktop/Assets/OrangeRemote.svg` 内容相同），资源在 `site/public/brand/logo.svg`。
橙色只保留为官网的辅助强调色（例如「产品演示」标记的小圆点）。

### 3.4 指南与更新日志做成独立页面

原型里是弹窗。所有者明确建议改为独立页面以便扩展、分享与维护，已照做：
`/guide`、`/changelog` 都是独立页面，首页只保留入口链接。

### 3.5 演示状态跨区块共享

首屏双端舞台与「睡前定时暂停」控制台共用 `src/scripts/demo-store.ts` 这一份状态，
在任意一处操作，两边一起变化（原型里这个联动是保留项）。
状态只存在于页面内存，**不发起任何网络请求，不连接真实设备**。

### 3.6 字体只用系统字体栈

原型引用了 Google Fonts（Inter / JetBrains Mono），国内访问不稳定，已移除。
改为系统字体栈，与产品本身的字体约定一致（见 `doc/DESIGN.md` 第 3 节）。

---

## 4. 内容口径（改文案前必读）

### 4.1 单一数据源

| 内容 | 位置 |
| --- | --- |
| 品牌、导航、页脚 | `src/data/site.ts` |
| 功能、兼容性、场景、三步流程 | `src/data/product.ts` |
| 版本、安装包、校验值、获取步骤 | `src/data/download.ts` |
| 版本更新日志 | `src/data/changelog.ts` |
| 常见问题 | `src/data/faq.ts` |
| 演示曲目与封面 | `src/data/demo.ts` |
| 使用指南正文 | `src/content/guide/*.md`（内容集合） |

页面模板里不要写死文案，改数据文件即可。

### 4.2 已核对的真实事实

依据 `doc/HANDOVER.md`、`doc/TESTING.md`（1.37–1.41）、`doc/CLOUD_MIGRATION.md`、
`doc/INSTALLATION.md`、`apps/web/src/view.ts`、`packages/protocol/src/types.ts`：

- 稳定版 **0.4.3**，发布于 2026-12-11；
- 安装包 `OrangeRemote-Setup-0.4.3.exe`，54,020,059 字节，
  SHA-256 `a1fcb669b99bf3d7324a18b3f2f43ee7b9859b0e2a0e49ad8f91922666081197`；
- 更新用单文件 `Nmrc.Desktop.exe`，192,608,484 字节，
  SHA-256 `7f1af32fb87cc2d11073c9a0ecc5fa9193947b3fd63d57a5b3378b42da0fd7b0`；
- 支持 Windows 10 19041 及以上 / Windows 11，当前用户安装，无需管理员权限；
- 播放器**只在网易云音乐 3.1.45 上实测过**；
- 手机端 iPhone Safari 与主屏幕已实测，**Android 未做真机验证**；
- 配对码一次有效、5 分钟内使用，换码作废旧码，绑定需电脑端确认；
- 定时暂停：15 / 30 / 60 分钟 + 自定义 1–180 分钟，记住上次时长，计时中可再加 10 分钟，
  计时在电脑上进行；
- 音量调节的是 **Windows 系统主音量**；
- 卸载默认保留配置与手机授权；
- 安装包**没有代码签名**。

### 4.3 原型中与真实软件不符、已修正的地方

| 原型写法 | 真实情况 | 处理 |
| --- | --- | --- |
| 进度条与播放时间 | 读不到进度 | **删除**，不画假进度 |
| 音量滑块暗示播放器音量 | 调节的是系统主音量 | 改为明确标注「Windows 系统音量」 |
| 循环 / 随机入口 | 读不到状态，不提供 | **删除** |
| 定时档位 15/30/45/60 | 真实是 15/30/60 + 自定义 1–180 + 再加 10 分钟 | 按真实界面还原 |
| 「兼容所有 SMTC 播放器」 | 只在网易云 3.1.45 实测 | 改为如实表述 |
| 下载弹窗「确认下载入口占位」 | 无公开下载 | 改为真实获取流程 |
| 更新日志「原型示意」 | 有真实版本记录 | 改为真实记录并标注旧架构 |
| 品牌标识 | 与产品不一致 | 换用真实声波标识 |
| 指南 / 更新日志弹窗 | — | 改为独立页面 |
| 桌面端浅色卡片 | 实际是深色界面 | 按真实深色界面还原 |

### 4.4 绝对不要做的事

- 不要把计划中、实验中或未验收的能力写成「已支持」（进度、循环、随机、播放器独立音量、
  搜索、歌单、指定歌曲播放都**没有**交付）；
- 不要用假数据占位（`doc/DESIGN.md` 第 12 节明确禁止）；
- 不要为了让官网更丰富而建议新增软件功能；
- 不要在官网加载境外 CDN、在线字体或统计脚本。

---

## 5. 设计系统

所有视觉变量集中在 `src/styles/tokens.css`，分三组：

1. **官网视觉**：暖白纸面 + 绿色强调（来自已确认的原型）；
2. **手机端真实界面令牌**：与 `apps/web/src/styles.css` 一致；
3. **桌面端真实界面令牌**：与 `apps/desktop/Theme/Tokens.xaml` 一致。

样式文件分工：

| 文件 | 职责 |
| --- | --- |
| `tokens.css` | 颜色、字体、字号、间距、圆角、阴影、动效、触控尺寸 |
| `base.css` | 重置、排版、无障碍、进场动画 |
| `components.css` | 按钮、导航、页脚、功能索引、定时控制台、步骤、场景、兼容性、收尾区 |
| `device.css` | 首屏与双端设备演示 |
| `pages.css` | 各内页与 Markdown 正文 |

**组件里不允许写死颜色、字号、圆角或阴影**，一律引用变量。
响应式断点无法用变量写在媒体查询里，统一记录在 `tokens.css` 末尾注释：
`640px`（单列起点）、`900px`（导航折叠）、`1120px`（桌面完整布局）。

组件清单：`Header`、`Footer`、`DeviceStage`、`TimerConsole`、`FeatureIndex`、
`WorkflowRail`、`ScenarioTabs`、`CompatGrid`、`ClosingSection`、`Icon`。
图标统一在 `Icon.astro` 的 `paths` 里维护（24px 网格、2px 描边、圆角端点），
不要在页面里散落内联 SVG。

---

## 6. 待办（按建议顺序）

1. **确认需求第 8 条的完整内容**（见第 2 节），必要时补做。
2. **和所有者确认部署位置**。注意 `https://music.orangestar.asia` 已经被手机遥控器 PWA 占用，
   **官网不能覆盖它**，需要另选域名或路径。
3. 真机复查：iPhone Safari 下的导航抽屉、双端演示布局、触控目标尺寸。
4. 补一轮无障碍与性能检查（对比度、焦点顺序、`prefers-reduced-motion`、图片懒加载）。
5. 可选增强（**不要提前做，也不要建空壳页面**）：
   - 把演示界面换成真实软件截图（所有者提过「后续替换为真实截图」）；
   - 历史版本归档页（等真的有多版本公开下载时再做）；
   - 「关于软件」页（当前没有独立内容，暂未创建）。
6. 手机端整页仍偏长（6663px）。首屏已压缩到「标题 + 主按钮 + 双端演示」一屏可见，
   如需继续压缩，优先看功能索引与场景区块。

---

## 7. 已知问题与坑

- **Git Bash 路径转换**：给脚本传 `/` 之类的参数会被 MSYS 转成 Windows 路径，
  必须加 `MSYS_NO_PATHCONV=1`，否则 puppeteer 报 `Cannot navigate to invalid URL`。
- **`page.waitForTimeout` 在当前 puppeteer-core 版本不存在**，用 `setTimeout` 包一层。
- **`[hidden]` 会被组件的 `display:flex` 覆盖**，已在 `base.css` 用 `[hidden]{display:none!important}` 兜底。
  新增带 `hidden` 的弹性容器时不用再单独处理。
- **进场动画有兜底**：`reveal.ts` 里 2.5 秒后会强制全部显示，
  避免脚本异常时内容长期不可见。改这段时不要删掉兜底。
- **Astro 7 的 zod**：`z` 从 `astro/zod` 导入，`astro:content` 导出的 `z` 已标记废弃
  （用后者会在 `astro check` 里报 hint）。
- **Astro 7.5.0 要求 Node ≥ 22.23.4**，本机恰好是 v22.23.4，升级 Node 前先确认。
- **npm 源**：本机 registry 是 `registry.npmmirror.com`，`registry.npmjs.org` 直连超时。
- **双端演示的构图**：电脑窗口右侧会被手机遮住 24px，所以 `.win-content` 的右内边距是 28px。
  改这两处时必须一起调，否则数值会被遮住（这个坑已经踩过一次）。
- **截图脚本的进场动画**：`tools/shot-site.mjs` 会注入样式关掉平滑滚动与进场动画，
  否则整页截图会出现未触发的空白区块。

---

## 8. 常用命令

```powershell
cd H:\Network-Music-Remote-Control\site

npm install          # 首次
npm run dev          # 本地开发
npm run build        # 生成 dist/
npm run preview      # 预览产物
npm run check        # Astro 类型与模板检查
```

截图检查（Git Bash）：

```bash
cd /h/Network-Music-Remote-Control
cd site && npm run build && npm run preview -- --port 4321 --host 127.0.0.1 &
cd /h/Network-Music-Remote-Control
MSYS_NO_PATHCONV=1 node tools/shot-site.mjs http://127.0.0.1:4321 .temp/site-shots / /download /guide /changelog /privacy
```

截图输出在 `.temp/site-shots/`（已被 `.gitignore` 忽略）。
脚本会同时检测横向溢出并打印结果。

---

## 9. 本次改动范围

- **新增**：`site/`（整个官网工程）、`tools/shot-site.mjs`（截图检查脚本）。
- **未改动任何现有应用代码**：`git status --short` 只有这两项为未跟踪状态，
  `apps/*`、`packages/*`、`doc/*` 均未修改。
- 交接时预览服务已停止，没有遗留后台进程。

---

## 10. 接手第一步建议

1. 读 `site/README.md`（工程结构与命令）；
2. 读本文第 3、4 节（决策与内容口径）；
3. 跑一遍 `npm run build` + `npm run check` 确认基线可用；
4. 打开原型 `orange_remote_windows.html` 对照一遍视觉，确认哪些设计还没吸收；
5. 向所有者确认需求第 8 条与部署位置，再继续开发。
