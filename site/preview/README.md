# 沉浸式官网 · 本机候选

在 `site` 目录先运行 `npm run build:hero`，再运行 `npm run preview:hero`。通过 [本机预览](http://127.0.0.1:4399/) 查看。预览服务仅监听本机，独立运行时请在启动它的终端结束进程。内页由现有官网源码构建，复制下载页地址时仍指向本机。正式站的构建和发布入口不引入预览。

首页和[连接步骤](http://127.0.0.1:4399/#workflow)仅演示本地界面，无音频、无控制连接。手机模型的切歌键、滑动封面和底部缩略图都能切换场景。右上角按钮可暂停整页动效，系统偏好减少动态时默认关闭动效。「打开手机遥控器」会跳至正式的遥控页。

点击步骤可依次查看电脑安装、手机扫码和试播示意。图形码无法配对，请在真正的电脑客户端内生成二维码。第三步的「试试切歌」和首屏使用同一组演示曲目。停用脚本时仍可读三步说明并使用下载、扫码帮助和遥控帮助链接。

候选站的 `astro.hero.config.mjs` 通过 `injectRoute` 加载现有下载、常见问题、隐私、版本说明和 404 页面，单独替换布局，不复制问答内容。合并正式站时如调整页面路径或布局导入，需一并检查这些路由。场景和暂停动效偏好仅写入当前标签页的会话存储。首页两屏共用固定风景，滚动由浏览器处理。

从仓库根目录运行 `node tools/check-site-hero.mjs`。通过 `NMRC_BROWSER` 指定 Chrome 路径，设置 `SITE_AXE_PATH` 后附加无障碍检查。截图及报告仅写入本地 `.temp/hero/`。

## 视觉素材

使用内置 imagegen 为本项目生成四张独立的横幅照片。脚本只做 WebP 编码和显示尺寸适配，封面用 CSS 居中显示同一张图。保存于 `public/scenes/`。名称和歌手为虚构演示内容。

### coast.webp · coast-cover.webp

Original fine-art music album landscape, edge to edge immersive panoramic 16:9 horizontal photograph. Cinematic analog film still, major label ambient music cover art, visual restraint and exquisite atmospheric depth, subtle grain. A single arresting focal point near the horizontal center at 53% height, also legible as a center-cropped square album. Compose generously with atmospheric darker edges, deep shadows, delicate texture. The entire frame is only the photograph, no mockup, no lettering, no watermark, absolutely no graphics or borders. The Pacific at blue hour in a luminous blue mist. A tiny lone white triangular sailing boat in the middle distance, perfectly readable white sail, dwarfed by a monumental far headland to the right rising through layers of mist. Deep ink navy, dusty indigo, gently pearlescent cool blue clouds and a hint of pale apricot light near horizon. A very bright silver path on the ocean below the sail, gentle ocean waves streaking from the middle to the bottom edge, soft dark coastal rocks and foaming water in the near foreground. Rich deep blue to soft silvery luminous blue gradient sky. Moody, expansive, tranquil, real.

### sunset.webp · sunset-cover.webp

Original fine-art music album landscape, edge to edge immersive panoramic 16:9 horizontal photograph. Cinematic analog film still, major label ambient music cover art, visual restraint and exquisite atmospheric depth, subtle grain. A single arresting focal point near the horizontal center at 53% height, also legible as a center-cropped square album. Compose generously with atmospheric darker edges, deep shadows, delicate texture. The entire frame is only the photograph, no mockup, no lettering, no watermark, absolutely no graphics or borders. A radiant orange sun floats low over softly rolling sea of clouds above long overlapping silhouettes of mountains in a warm persimmon sunset. A flock of five small wild geese in mid flight passes just to the right of sun, silhouetted against a band of glowing pale saffron sky. Rich warm muted burnt orange, amber, old rose and deep burgundy-black. Quiet feeling of being high above the world. Dreamy, elegant.

### night.webp · night-cover.webp

Original fine-art music album landscape, edge to edge immersive panoramic 16:9 horizontal photograph. Cinematic analog film still, major label ambient music cover art, visual restraint and exquisite atmospheric depth, subtle grain. A single arresting focal point near the horizontal center at 53% height, also legible as a center-cropped square album. Compose generously with atmospheric darker edges, deep shadows, delicate texture. The entire frame is only the photograph, no mockup, no lettering, no watermark, absolutely no graphics or borders. Rainy Japanese city by night. One silver electric commuter train with glowing old warm windows and twin headlights rounding a bend in the middle of the frame, elevated railway curving in a strong diagonal from bottom left through center towards right, city buildings dissolving into mist and violet twilight. Inky dark blue, deep purple, subtle mauve, small pink and amber bokeh lights reflected in wet tracks. Nostalgic, beautiful, realistic night photography. Do not include signs, letters or words.

### forest.webp · forest-cover.webp

Original fine-art music album landscape, edge to edge immersive panoramic 16:9 horizontal photograph. Cinematic analog film still, major label ambient music cover art, visual restraint and exquisite atmospheric depth, subtle grain. A single arresting focal point near the horizontal center at 53% height, also legible as a center-cropped square album. Compose generously with atmospheric darker edges, deep shadows, delicate texture. The entire frame is only the photograph, no mockup, no lettering, no watermark, absolutely no graphics or borders. A winding path through a quiet lush primeval cedar forest in morning fog. Gorgeous diagonal shafts of bright warm sunlight coming down through tall trunks from the upper right, pooling at the center of the path. Rich varied deep emerald and eucalyptus greens, luminous pale lime-gold light, rolling waves of moss and ferns in the foreground in delicate focus. Dreamy and rich like a slow song, an intimate secret place. No people.
