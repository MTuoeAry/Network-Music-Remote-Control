# Orange Remote 官方网站

官网是独立的静态站点工程，位于仓库根目录的 `site/`，**不并入根目录的 npm workspaces**，
这样安装官网依赖不会影响现有应用（`apps/*`、`packages/*`）的构建与锁文件。

## 技术栈

- **Astro 7 + TypeScript**，纯静态输出，产物在 `site/dist/`，可部署到任意静态托管。
- 不使用任何在线字体、统计脚本或第三方 CDN；字体走系统字体栈，图标为本地 SVG，演示封面为本地 WebP。
- 没有运行时服务端能力，构建产物不依赖 Node。

## 目录结构

```
site/
├── astro.config.mjs        站点配置（域名、base、输出格式）
├── src/
│   ├── content.config.ts   常见问题的内容集合定义
│   ├── content/guide/      问题与解答（Markdown）
│   ├── data/               产品、下载、版本说明、导航、演示数据（类型化）
│   ├── layouts/            全站基础布局
│   ├── components/         可复用组件（连接演示、图标等）
│   ├── pages/              页面：/ /download /guide /changelog /privacy
│   ├── scripts/            交互脚本（演示状态、导航、进场、问题定位）
│   └── styles/             设计系统与页面样式
└── public/                 静态资源（品牌标识、演示封面）
```

## 设计系统

首页和连接步骤共用四幅风景。演示在本机运行，不播放音频、不连接设备。手机模型可切歌、滑动封面和调节示意音量。连接步骤可切换安装、扫码和无声试播。当前标签页保存风景与暂停动效偏好，页面保留原生滚动。

- `src/layouts/Frame.astro` 提供全站导航、风景与页面元信息，内页由 `BaseLayout.astro` 复用。
- `src/data/tracks.ts`、`src/scripts/hero.ts` 与 `src/scripts/scene.ts` 维护演示及场景状态。图片在 `public/scenes/`，来源见[素材与预览记录](preview/README.md)。
- `src/components/Workflow.astro` 复用三步说明，演示二维码不能配对。页面样式见 `hero.css`、`workflow.css`、`pages.css`、`inner.css`。
- 下载页复制当前页链接。常见问题保留安装、配对、控制等锚点。版本说明展示当前正式版本，历史记录指向 GitHub Releases。

## 内容口径

官网只描述**已经交付并验证过**的能力，改文案前请先核对源码与 `doc/TESTING.md`：

- 播放进度、循环 / 随机、播放器内部音量、队列点歌仅在网易云音乐受支持且电脑读回可用时展示；其他播放器按实际能力降级，不提供无效按钮；
- 音量区分 **网易云独立音量** 与 **Windows 系统主音量**，系统主音量会影响其他软件，文案必须写明；
- 播放器兼容性只声明在网易云音乐上实测过；网易云黑胶歌词详情页期间读不到进度，需收起回主界面；
- 同一 Wi-Fi 下自动尝试局域网直连，直连不可用或跨网络时自动走云端；直连需要防火墙允许本程序入站连接，被拦截时云端遥控仍正常；
- 下载页直接链接本仓库的版本化 GitHub Release 安装包；版本、大小和校验值集中在 `src/data/download.ts`，发布新版本时一起核对更新。
- 0.4.5 起新电脑首次联网自动登记，手机扫码后仍须电脑确认。原授权文件仅供恢复使用。

## 常用命令

```powershell
cd site
npm install
npm run dev        # 本地开发
npm run build      # 生成 dist/
npm run preview    # 预览构建产物
npm run check      # Astro 类型与模板检查
```

## 截图检查

仓库根目录提供了 `tools/shot-site.mjs`，用系统 Edge 按多种视口截图并检测横向溢出：

```powershell
npm run build --prefix site
npm run preview --prefix site -- --port 4321 --host 127.0.0.1
# 另开终端（Git Bash 下需要 MSYS_NO_PATHCONV=1）
node tools/shot-site.mjs http://127.0.0.1:4321 .temp/site-shots /
```

## 部署

正式官网为 `https://orangestar.asia`，静态资源由独立 Worker `orange-remote-site` 托管。`music.orangestar.asia` 和历史 staging 别名均属于手机 PWA，不能覆盖。

在 `site/` 下使用以下命令。前两条仅构建和检查，最后一条仅在获准发布官网时执行。

```powershell
npm run check
npm run deploy:check
npm run deploy:production
```

普通 `npm run build` 未设置 `SITE_URL` 时为本地预览构建，不生成 canonical / `og:url`，并输出 `noindex,nofollow`。
设置后五个页面生成各自的正式链接；配置为现有 PWA 域名会直接拒绝构建。
此设置只决定静态元信息，不会执行部署、修改 DNS 或访问手机服务。

依赖使用 `npm ci` 按 `site/package-lock.json` 安装，静态托管输出目录为 `dist/`。

产物是纯静态文件，可以放到 Cloudflare Pages、任意对象存储或自己的 Web 服务器。
注意不要和 `music.orangestar.asia` 上的手机遥控器入口冲突——那是应用本身的 PWA，不是官网。

## 回归检查

正式构建可在本机隔离检查，预览和测试各用一个终端，从仓库根目录执行。

```powershell
npm run build:production --prefix site
npm run preview --prefix site -- --port 4321 --host 127.0.0.1
# 另一终端指定已安装的 axe.min.js 即可附加自动无障碍检查
$env:SITE_AXE_PATH = (Resolve-Path .temp/site-audit/node_modules/axe-core/axe.min.js).Path
node tools/check-site-hero.mjs http://127.0.0.1:4321
```

结果在 `.temp/site-production/`。脚本检查正式元信息、六种尺寸、交互、触摸、锚点、下载页剪贴板回退、减少动效和脚本停用。自动检查不能代替真机和屏幕阅读器验证。4399 预览使用相同源码并独立输出到 `site/preview/dist/`，见[本机说明](preview/README.md)。
