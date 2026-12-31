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
│   ├── components/         可复用组件（导航、页脚、双端演示、定时控制台等）
│   ├── pages/              页面：/ /download /guide /changelog /privacy
│   ├── scripts/            交互脚本（演示状态、导航、进场、问题定位）
│   └── styles/             设计系统与页面样式
└── public/                 静态资源（品牌标识、演示封面）
```

## 设计系统

首页采用石墨色背景、银白文字和薄荷绿提示。双端演示与黑胶唱片共用三首虚构曲目的本地封面，切歌时同步更新，暂停时唱片停转。页面内的「第一次使用」跳至 `#workflow`，展示安装、扫码、控制三个步骤。演示不连接真实设备。
`src/data/home.ts` 管理首页内容，`home.css` 管理结构，`DeviceStage` / `device.css` 管理双端展示。
全站基础配色在 `tokens.css` 的 `.site-shell` 作用域，黑胶旋转、定时表盘及转场在仅首页加载的 `motion.css`。
`motion.ts` 处理随音量起伏的示意频谱、唱片与表盘的滚动转场和定时演示。桌面转场优先用浏览器滚动时间线抵消页面位移，按帧间隔平滑缩放和交接，保留原生滚动。频谱不读取音频，转场时复用当前波形，停止滚动后恢复。暂停、静音、离屏或页面隐藏时停止绘制。窄屏与超高视口保留独立表盘。定时演示按 180 倍速将 15 分钟缩短为 5 秒，可以取消。到时仅暂停网页演示。系统选择减少动态效果时关闭视差和循环动画。
演示是提炼后的视觉展示，不是实际客户端截图；仅提供已交付的媒体操作，不显示假进度条。
下载页可复制当前下载页地址，拒绝剪贴板权限时显示手动复制入口。`/guide#troubleshoot` 等既有地址直接展开对应问题。页脚的 `/changelog` 只说明当前正式版，历史记录链接到 GitHub Releases。

通用视觉变量集中在 `src/styles/tokens.css`，分三组：

1. **官网视觉**：全站石墨色与薄荷色强调；
2. **手机端真实界面令牌**：与 `apps/web/src/styles.css` 一致；
3. **桌面端真实界面令牌**：与 `apps/desktop/Theme/Tokens.xaml` 一致。

组件里不允许写死颜色、字号、圆角或阴影。响应式断点记录在 `tokens.css` 末尾的注释里。

## 内容口径

官网只描述**已经交付并验证过**的能力，改文案前请先核对源码与 `doc/TESTING.md`：

- 不展示播放进度、循环 / 随机、播放器内部音量——这些能力当前不提供；
- 音量调节的是 **Windows 系统主音量**，文案必须写明；
- 播放器兼容性只声明在网易云音乐上实测过；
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

普通 `npm run build` 未设置 `SITE_URL` 时为本地预览构建，不生成 canonical / `og:url`，并输出 `noindex, follow`。
设置后五个页面生成各自的正式链接；配置为现有 PWA 域名会直接拒绝构建。
此设置只决定静态元信息，不会执行部署、修改 DNS 或访问手机服务。

依赖使用 `npm ci` 按 `site/package-lock.json` 安装，静态托管输出目录为 `dist/`。

产物是纯静态文件，可以放到 Cloudflare Pages、任意对象存储或自己的 Web 服务器。
注意不要和 `music.orangestar.asia` 上的手机遥控器入口冲突——那是应用本身的 PWA，不是官网。

## 回归检查

在仓库根目录执行（先按上文启动本地预览）：

```powershell
npm install --prefix .temp/site-audit --no-save --package-lock=false axe-core
node tools/check-site.mjs
```

axe 仅安装在忽略的临时目录，不进入官网依赖、源码或构建产物。
也可以用 `SITE_AXE_PATH` 指向已安装的 `axe.min.js`。
脚本只接受本机地址，检查五页、链接与锚点、键盘导航、演示联动、定时、窄屏页头、减少动效及脚本加载失败；包含默认页与展开状态的 axe 检查。
自动检查不能替代真机/屏幕阅读器验证，详细结果与截图见[本轮记录](../doc/evidence/site-20261212/README.md)。
