# 第三方代码与资源

本文件记录当前依赖及资源来源，**不把第三方作品重新许可为 MIT**。Orange Remote 自有代码已由所有者授权采用根目录 [MIT License](LICENSE)。

## 0.5.0 局域网直连原生库

正式版默认启用局域网直连，新增 `MediaToolkit.WebRtc.Native.win-x64` 0.24.6.1（[MediaToolkit.NetCore](https://github.com/Rukhlov/MediaToolkit.NetCore)），NuGet 声明许可为 **MPL-2.0**，内含 libdatachannel 0.24.x 及静态链接的 OpenSSL、libsrtp、libjuice、usrsctp。`datachannel.dll` 随单文件程序内嵌分发，MPL-2.0 全文已收录于 [licenses/desktop/MPL-2.0.txt](licenses/desktop/MPL-2.0.txt)，并由 `scripts/generate-desktop-notices.mjs` 嵌入 EXE 的第三方声明，用户可在「设置 → 开源许可」查看。MPL-2.0 不因项目采用 MIT 而改为 MIT；对应的源文件获取方式遵循该许可第 3 节。

## 本地 0.4.4 修复状态（尚未发布）

桌面改为 .NET / WindowsDesktop 10.0.16，仅保留实际使用的 QRCoder。未使用的 Windows.Compatibility、Hosting、System.Text.Json 包引用已移除，因而不再打包旧 SNI、旧 Pkcs/Xml 包和其他无用传递依赖。Windows SDK .NET 投影仍按 Microsoft SDK 条款分发，并不因此改为 MIT；保留[官方许可原文 RTF](licenses/desktop/Windows-SDK-LICENSE.rtf)与[转换后的可读文本](licenses/desktop/Windows-SDK-LICENSE.txt)。来源是 NuGet 包 licenseUrl 指向的 https://aka.ms/WinSDKLicenseURL 。

`scripts/generate-desktop-notices.mjs` 在打包前按真实还原结果收集适用声明，生成 `apps/desktop/Assets/THIRD-PARTY-NOTICES.txt`，作为资源嵌入 EXE。用户在“设置 → 开源许可”读取当前 EXE 的声明；安装器也展示项目 MIT。内置更新只替换同一个 EXE，声明随包更新，不依赖可能过期的安装目录旁置文件。尚未替换线上 0.4.3 文件。

## 原始 0.4.3 审计清单（历史，不是 0.4.4 包内容）

| 内容 | 来源与许可证 | 当前处理 |
| --- | --- | --- |
| 手机扫码识别 jsQR 1.4.0 | [cozmo/jsQR](https://github.com/cozmo/jsQR)，Apache-2.0 | 原许可随 PWA 保存在 [apps/web/public/licenses](apps/web/public/licenses/README.txt)；未修改库源码 |
| 桌面二维码 QRCoder 1.6.0 | [codebude/QRCoder](https://github.com/codebude/QRCoder/tree/bd980577640c47f8bb881cf24c8443415a579d36)，MIT | 原许可已收录 [QRCoder-1.6.0-MIT.txt](licenses/desktop/QRCoder-1.6.0-MIT.txt) |
| 官网部分线性 SVG 路径 | [Feather](https://github.com/feathericons/feather)，MIT，Cole Bemis | 图标路径经过组合/精简；原许可见 [feather-LICENSE.txt](site/public/licenses/feather-LICENSE.txt)，随静态站点输出 |
| .NET 与 Windows Desktop 运行时、Microsoft 扩展和其他 NuGet 依赖 | 主要为 MIT，含 Apache-2.0 和下述专有组件 | 原始声明见 [licenses/desktop](licenses/desktop/README.md)；现有 0.4.3 安装包尚未带齐这些文件，不能把本次仓库补录当成旧包已修复 |
| `sni.dll`（SQL Client SNI，传递依赖） | [runtime.win-x64.runtime.native.System.Data.SqlClient.sni 4.4.0](https://www.nuget.org/packages/runtime.win-x64.runtime.native.System.Data.SqlClient.sni/4.4.0)，Microsoft .NET Library 专有再分发条款 | 已确认存在于 0.4.3 单文件程序；保留专有条款，不能作为 MIT 代码再许可；下次发行前核实其分发要求 |
| Inno Setup 7.1.1 安装器 | [Inno Setup License](https://jrsoftware.org/files/is/license.txt) | 使用未修改安装工具；保留其现有版权和网站信息，不声称为 Orange Remote 原创 |

## 构建与开发工具

本地补丁已经更新存在公告的开发依赖；官网 css-what 通过显式 override 到 8.1+ 修复，保持 Astro 7，不接受 audit 建议的框架降级。具体新版本及扫描见[本地修复记录](doc/PUBLIC_RELEASE_HARDENING.md)。下文数量是原始审计时的锁文件快照，不代表新锁文件总数。

2026-12-12 对锁文件逐项检查：根工程 312 条外部 npm 包记录，官网 341 条（包括可选平台包；不代表均被安装或分发）。许可字段未缺失。主要为 MIT、ISC、Apache、BSD，也包含 LGPL 的 libvips/sharp 原生组件以及官网工具链 MPL-2.0 的 lightningcss。

这些原生图像/样式工具用于构建或本地开发，没有随静态官网、PWA 或 Windows 客户端一并分发。npm 中的 `dependencies`/`devDependencies` 标签不能单独证明实际分发范围。本轮没有修改这些库或把 `node_modules` 打入安装包。若以后分发构建工具、容器或这些库的修改版本，应重新核对对应许可证，不能因项目选择 MIT 而忽略 LGPL/MPL 义务。

桌面还原清单共 86 个 NuGet 包：81 个 MIT 表达式、1 个 Apache-2.0 表达式；3 个 SNI 平台包使用随包专有许可，System.Numerics.Vectors 4.5.0 随包文件为 MIT。只有 x64 SNI 在已验收的 x64 包内。具体原文映射见 [索引](licenses/desktop/index.json)。

## 品牌、演示资源与截图

- `apps/desktop/Assets`、PWA 与官网的三柱声波品牌图使用项目内 SVG/生成脚本；不是网易云或 Spotify 的商标素材。
- 官网 `site/public/covers/*.webp` 为本项目生成的虚构摄影演示封面；曲目和艺人是示例，不是正版专辑资源。它们不依赖外部图片 CDN。
- 网站几何 SVG 演示封面是项目本地资源。运行中从播放器取得的实际专辑封面不属于 Orange Remote 的许可授权范围，不应连同用户缓存公开分发。
- 历史实测截图可能包含第三方界面、封面及私人内容，不能笼统许可为 MIT；一张涉及私人桌面的截图已从本分支当前树移除，历史处理仍待所有者决定。
- 未发现将 SMTCPlayer/NeteaseWatcher 等竞品实现复制到当前业务源码的证据；调研文档引用链接不等于代码再分发。AI 辅助产生代码的独创性、外部原型和资源权利仍需所有者确认，本次静态检查不能证明完整版权链。

自有代码已采用 MIT；第三方例外继续有效。原始问题见 [公开前审计](doc/PUBLIC_RELEASE_AUDIT.md)，本地处理及尚未执行的远端操作见 [修复记录](doc/PUBLIC_RELEASE_HARDENING.md)。
