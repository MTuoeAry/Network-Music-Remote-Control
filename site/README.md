# Orange Remote 官方网站

官网是独立的静态站点工程，位于仓库根目录的 `site/`，**不并入根目录的 npm workspaces**，
这样安装官网依赖不会影响现有应用（`apps/*`、`packages/*`）的构建与锁文件。

## 技术栈

- **Astro 7 + TypeScript**，纯静态输出，产物在 `site/dist/`，可部署到任意静态托管。
- 不使用任何在线字体、统计脚本或第三方 CDN；字体走系统字体栈，图标与封面都是本地 SVG。
- 没有运行时服务端能力，构建产物不依赖 Node。

## 目录结构

```
site/
├── astro.config.mjs        站点配置（域名、base、输出格式）
├── src/
│   ├── content.config.ts   使用指南的内容集合定义
│   ├── content/guide/      使用指南正文（Markdown）
│   ├── data/               产品、下载、更新日志、导航、演示数据（类型化）
│   ├── layouts/            全站基础布局
│   ├── components/         可复用组件（导航、页脚、双端演示、定时控制台等）
│   ├── pages/              页面：/ /download /guide /changelog /privacy
│   ├── scripts/            交互脚本（演示状态、导航、进场、目录高亮）
│   └── styles/             设计系统与页面样式
└── public/                 静态资源（品牌标识、演示封面）
```

## 设计系统

所有视觉变量集中在 `src/styles/tokens.css`，分三组：

1. **官网视觉**：暖白纸面 + 绿色强调；
2. **手机端真实界面令牌**：与 `apps/web/src/styles.css` 一致；
3. **桌面端真实界面令牌**：与 `apps/desktop/Theme/Tokens.xaml` 一致。

组件里不允许写死颜色、字号、圆角或阴影。响应式断点记录在 `tokens.css` 末尾的注释里。

## 内容口径

官网只描述**已经交付并验证过**的能力，改文案前请先核对源码与 `doc/TESTING.md`：

- 不展示播放进度、循环 / 随机、播放器内部音量——这些能力当前不提供；
- 音量调节的是 **Windows 系统主音量**，文案必须写明；
- 播放器兼容性只声明在网易云音乐上实测过；
- 下载页不提供公开下载直链：发布仓库是私有的，云端下载接口需要设备授权。
  如果以后开放公开下载，把 `src/data/download.ts` 里的 `installerUrl` 填上即可，模板会自动切换成下载按钮。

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

产物是纯静态文件，可以放到 Cloudflare Pages、任意对象存储或自己的 Web 服务器。
注意不要和 `music.orangestar.asia` 上的手机遥控器入口冲突——那是应用本身的 PWA，不是官网。
