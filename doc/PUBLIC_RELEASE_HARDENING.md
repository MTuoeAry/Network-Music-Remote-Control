# MIT、历史隐私与发行安全修复（本地）

> **2026-12-14 后续已获授权正式发布**：GitHub 历史及 0.4.4 Latest 已更新，官网源码下载链接已同步，现有授权/更新机制验收通过。当前状态见 [发行记录](RELEASE_0.4.4.md)。本页以下“本地/未发布/不推送”记录的是 2026-12-12 修复阶段。

2026-12-12，所有者授权采用 MIT，处理历史隐私、许可声明和旧依赖，明确暂不推送或部署。

## 已完成的代码与打包修复

- 自有代码采用根目录 [MIT License](../LICENSE)，署名 `MTuoeAry`；各 npm 包和桌面包元信息同步。第三方代码/资源继续保留原条款，旧 MIT 草案已移除。
- 桌面候选 **0.4.4** 使用 .NET/WindowsDesktop **10.0.16**；SDK 由 `global.json` 固定为 **10.0.405**。只在忽略目录安装了构建 SDK，未替换系统 SDK，也未升级正式客户端。
- 移除未使用的 `Microsoft.Windows.Compatibility`、`Microsoft.Extensions.Hosting`、`System.Text.Json` 显式包引用；JSON 使用运行时自带实现。旧 SNI、Pkcs/Xml 等传递包不再进入新发行包。只保留实际使用的 QRCoder。
- `generate-desktop-notices.mjs` 从实际还原清单收集 QRCoder、.NET、WindowsDesktop 和 Windows SDK 声明，失败时停止打包；合并文本嵌入 EXE，可在“设置 → 开源许可”阅读。安装器展示 MIT，更新后声明随同一个 EXE 更新，不依赖旁置文件。
- Windows SDK .NET 投影保留 [Microsoft 官方许可](https://aka.ms/WinSDKLicenseURL)，不将其改标为 MIT。原 RTF 和仅做格式转换的可读文本都已保留。旧 SNI 分发要求通过移除无用依赖解决，没有改用新的数据库或架构。
- Wrangler 更新至 **4.173.1**、Miniflare 至 **5.20261208.1**，旧测试参数使用官方 `convertV4MiniflareOptions()` 适配，生产 Worker 业务代码和 Wrangler 正式配置未改。
- Astro 保持 **7.x**，更新为 **7.5.1**；唯一额外约束是 `css-what >=8.1.0` 的 override，处理已知公告，并经过实际构建、SVG/页面和交互回归。[上游修复说明](https://github.com/fb55/css-what/releases/tag/v8.1.0)。没有使用 audit 的框架降级建议。

## 本地验证与产物

| 检查 | 结果 |
| --- | --- |
| 根工程官方 npm audit | 0 条已知漏洞 |
| 官网官方 npm audit | 0 条已知漏洞 |
| 新桌面 NuGet 官方源（含传递依赖） | 未报告有漏洞的包；另核对实际运行时为最新 10.0.16 |
| 桌面回归 | 42 组通过，含嵌入许可及实际 WPF 视图资源、只读滚动、布局和离屏渲染 |
| 原生 .NET WebSocket | 4 项通过；认证头、过期/旧会话拒绝、去重、配对和吊销语义保留 |
| Cloudflare 隔离环境 | 21 项通过，含配对、吊销、设备隔离、离线、指令白名单和更新鉴权 |
| 共享协议 / 旧 Node 后端 | 41 / 54 项通过；本地原生 SQLite 按现有 Node 22 环境重建后通过 |
| 官网 | 35 文件 Astro check 0 错误/警告；5 页构建；13 个可访问性场景、演示交互和布局检查通过 |
| 实际包升级 | 使用完整 0.4.3 / 0.4.4 EXE 的隔离副本，实际文件替换成功；模拟启动失败恢复精确旧字节 |
| 安装包 | Inno 7.1.1 编译、离线解包；内部 EXE 与更新元数据 SHA-256 相同，包含完整嵌入声明，没有附带个人配置 |

运行时依据 [Microsoft 支持表](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)，10 为受支持 LTS；本机 Windows 10（19045）已启动新 EXE。Windows 自身的厂商支持范围按其生命周期计算，不把“程序可运行”当成操作系统仍受支持的保证。

本地产物（尚未上传，不能把这些地址当成已存在的 GitHub 发行）：

- `artifacts/desktop-release/0.4.4/OrangeRemote-Setup-0.4.4.exe`：55,431,631 字节；SHA-256 `0376ee2cddd4b71d3fbecd805ad9c5072e12588cc01e155e05d9cf405ccdef06`。
- 同目录 `Nmrc.Desktop.exe`：198,999,048 字节；SHA-256 `879b28026f741be513e86901aebf752a7e9eec98a1230ca442e66566e218e8bd`。
- 两份元数据格式和原自动更新完全相同；没有更改 `apps/desktop/Updates/`、认证协议、配置格式、命令模型或生产更新端点。

[验证摘要](evidence/release-hardening-20261212/verification.json)、[桌面回归输出](evidence/release-hardening-20261212/desktop-checks.txt)、[许可视图渲染](evidence/release-hardening-20261212/license-view-render.png)。许可图是实际 WPF 控件树的离屏渲染，不是 Windows 窗口截图；原生窗口检查工具连续返回窗口身份错误，备用入口也未能初始化，因此不声称完成鼠标点击验收。

## 历史清理的本地交付

为保留现有工作树与当前运行版本，**不在原仓库原地重写**。离线备份位于忽略目录 `.temp/release-hardening/backups/before-hardening.bundle`，已经过 bundle verify；它仍含原始隐私，禁止公开或推送。原仓库和原云端工作树只作开发/恢复用途，后续不能把未清理的旧分支混回公开历史。

清理副本的位置为 **`H:\OrangeRemote-public-clean.git`**，是独立本地镜像，不是新建 GitHub 仓库。`git-filter-repo` 对完整本地分支、标签及可达历史执行：

1. 删除全部历史 `tools/probe/.shots/` 私人截图。
2. 将私人作者/提交者邮箱永久映射为 GitHub noreply，保留公开署名；新工作提交也使用 noreply。
3. 将真实设备示例 ID、机器名、个人用户目录和正文中的私人邮箱替换为通用示例，同时处理提交说明。
4. 清理镜像不配置远端；不与原仓库共享 objects，避免恢复点和旧引用偷偷保留原内容。
5. 逐个检查清理后所有对象（包括非当前分支），确认指定隐私字节、旧截图路径、原始恢复引用均不在镜像；补跑 Gitleaks 和 `git fsck`。

实际 ref/提交映射、扫描报告和验收结果写入本机忽略目录 `.temp/release-hardening/history-verification.json`、`filter.log` 及镜像 `filter-repo/commit-map`。这些本地记录用于将来审查推送范围，不把私人替换输入、离线备份放进公开提交。历史中的旧 SHA 文档引用应通过本地映射定位，不能直接假定仍是新提交 ID。

首次清理已验收：16 个本地分支、2 个标签，逐对象隐私匹配为 0；Gitleaks 仅有已核对的提示偏好键误报，`git fsck` 通过。清理后当前产品与打包源码树逐字节等于已测试版本，从清理后的源码归档再次编译成功。最终镜像只导入分支/标签；Codex 会话捕获等工具内部引用与未引用对象不作为公开内容导入，原始备份继续保留。后续提交补齐最终验收记录时重新生成同一路径的最终镜像，具体提交和对象计数以忽略目录的最终 JSON 为准。

**远端没有被清理。** GitHub 旧分支、旧标签源码包、缓存和别人已下载的副本仍可能保留原内容；本地改写不能让它们自动消失。正式推送时需要逐 ref 核对预期旧值、审查标签变化，并按需要向 GitHub 请求清理缓存；本轮不执行任何外部步骤，也不覆盖旧发行附件。

## 明确未执行的操作

- 没有推送、修改 GitHub 可见性、更新正式域名/DNS、部署 Worker/PWA 或上传 Release。
- 没有把 0.4.4 安装到当前正式目录；安装器采用离线解包验证，另启动提取后的新程序和独立假凭据 profile，未连接正式服务。
- 没有调用更新辅助程序的正式 IPC 入口，避免误触当前 0.4.3。隔离替换测试复用现有 `UpdateInstaller.ReplaceAsync`，模拟的是启动回调失败，不冒充真实启动握手验证。
- 朋友另一台电脑的完整安装/SmartScreen 与 iPhone 扫码仍属后续实际使用验证。本轮没有改变手机授权恢复、配对限制、凭据吊销或自动更新底层。

依赖扫描只反映查询时已知公告，不保证以后没有新公告。以后修改依赖版本时，应更新嵌入声明并以新版本号生成不可变发行包；当前官网链接仍指向已上线的 0.4.3，待正式发布后再连同元数据更新。
