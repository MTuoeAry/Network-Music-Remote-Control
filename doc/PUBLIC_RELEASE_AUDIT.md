# Orange Remote 公开源码与下载审计

> **后续已授权并在本地修复**：所有者确认采用 MIT、清理历史隐私并处理许可和依赖。当前结果以 [PUBLIC_RELEASE_HARDENING.md](PUBLIC_RELEASE_HARDENING.md) 为准。本页保留原始审计证据，以下“待确认/未修复”指审计当时；远端尚未推送或部署。

日期：2026-12-12（北京时间）。工作分支：`codex/public-release-audit`，审计基线 `7978fed`。

## 结论

**审计已完成，存在发行前待处理项，不能判为全部通过。** 未发现真实设备 Token、维护 Token、GitHub/Cloudflare API 凭据或私钥进入已检查的 Git 内容/发行包；发现历史隐私截图、提交邮箱、许可分发缺口和旧依赖安全问题。

开始审计时，GitHub 连接器和不带认证的 REST API 均返回 `private:false / visibility:public`，正式安装包也能匿名下载。仓库在本轮工作开始前已处于公开状态；本轮没有修改其可见性。审计无法确认是谁、何时切换，也无法证明此前无人下载。

本轮只做本地审计、文档/资源整理和官网下载页修改。没有推送、强推、改写历史、改标签、删除远端文件、发布新版本、部署云服务、改 DNS 或修改现有认证/更新逻辑。

## 1. Git、配置与私人信息

### 覆盖范围与方法

- 通过 GitHub API 枚举远端全部 **2 个分支**（`main`、`codex/cloud-relay`）、**2 个标签**（`v0.4.1`、`v0.4.3`），并使用 HTTPS fetch 更新全部分支/标签；未浅克隆，未改变远端。
- 远端 `main` 为 `715119f`（45 个提交），`codex/cloud-relay` 为 `0cab92b`（90 个提交）；发行标签分别指向 `1b79587` 和 `64477f1`。本地各开发分支、Codex 引用及 reflog 也纳入：共 **97 个唯一提交对象**，其中分支/标签可达提交 96 个。
- 遍历对象和额外未引用 blob：**963 个唯一文件 blob，24,299,623 字节**，包括 28 个本地未引用 blob。这些对象不一定全部曾推送。
- 官方 Gitleaks **8.30.1**，下载包核对官方 SHA-256；扫描 `git --log-opts="--all --reflog" --redact=100 --ignore-gitleaks-allow --max-decode-depth=3`，另检查准备公开的当前文件快照。Git 补丁扫描日志实际计数 96；额外 reflog/未引用内容由独立对象扫描覆盖，不将工具漏扫当成通过。
- 补充检查实际本地 DeviceToken/维护 Token 的精确 UTF-8/UTF-16 匹配、凭据赋值、私钥标记、带认证片段的 URL、真实 DeviceId 和机器身份；对 **117 张历史唯一 PNG** 做离线 jsQR 解码，没有识别到二维码内容。二维码未检出不能保证图片没有可读私人文字。
- 检查了配置示例、两份 Wrangler 配置、脚本、开发文档、忽略规则及 Git 作者信息。原始结果只保存到被忽略的 `.temp/public-release-audit/`，未上传审计数据或本地凭据。

### 结果

| 事项 | 判定 | 当前处理 / 剩余工作 |
| --- | --- | --- |
| Gitleaks 唯一历史及当前树命中 | 误报：`A2HS_DISMISS_KEY` 是本地提示偏好键，不是凭据 | 人工判定，未通过添加忽略规则隐藏结果 |
| 14 个补充规则命中 | 测试固定假 Token/测试 URL，包括一个未引用旧测试 blob | 已核对上下文；不属于正式授权 |
| 真实设备 Token / 本地维护 Token | 未在所检查 Git 对象或正式客户端字节中发现 | 不因此宣称不存在其他未知格式或未取得的凭据 |
| `doc/API.md` 的真实 DeviceId | 标识符，不能单独完成认证；属于不必要的个人设备关联 | 当前示例改为 `dev_example`，历史仍保留 |
| 早期桌面截图 `tools/probe/.shots/cloudmusic-state.png` | **隐私问题**：含聊天标题、聊天内容片段、浏览器标签/地址、桌面路径及部分账号标识 | 本分支当前树移除，原图仅在忽略目录留本地副本；2 个远端分支和 2 个发行标签都仍含该图 |
| 提交作者邮箱 | 历史作者使用私人 QQ 邮箱 | 本轮不在报告复写地址；切换以后新提交为 noreply 不能清掉旧邮箱。历史处理需所有者另行授权 |
| 机器名、用户目录和历史运维记录 | 低于凭据泄露的隐私/可读性问题 | 当前 API 示例、测试文字、官网参考路径已脱敏，README 开发路径已改为相对工作区生成；历史仍可检索 |
| Cloudflare 账户/部署/隧道 ID、正式域名、仓库名 | 公开标识符，不等同于访问密钥 | 不据此要求轮换生产凭据；真正凭据继续使用忽略文件/平台 Secret |

**删除当前树中的截图不等于删除历史。** GitHub 两个发行的自动源码压缩包也对应旧标签，仍包含旧树；本轮没有替换标签。对于已经公开的内容，重写历史也不能回收别人下载、fork 或缓存的副本。

## 2. Actions 与发行文件

连接器和匿名 API 均返回 Actions runs **0**、artifacts **0**，PR **0**。因此当前没有可下载的 Actions 日志或构建附件，不存在“已扫描某份日志”的结论；已经删除、过期或服务端不可枚举的历史不能审计。GitHub 在仓库公开后会公开 Actions 历史和日志，见[官方说明](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/managing-repository-settings/setting-repository-visibility)。

两份现有工作流均为手动触发：Cloudflare 凭据取自 Actions Secrets，桌面发行使用 `github.token`，先生成 Draft；源码中未见硬编码凭据。没有读取平台 Secret 值，也没有触发工作流。是否启用 environment 审批/仓库保护可在最终发布前由维护者核对，未擅自变更设置。

完整枚举 **2 个发行、6 个附件**，无其他草稿返回：

| 发行 | 文件 | 字节数 | 检查 |
| --- | --- | ---: | --- |
| v0.4.3 稳定 | OrangeRemote-Setup-0.4.3.exe | 54,020,059 | 从正式公开链接匿名完整下载；SHA-256 与 GitHub digest、本地包和安装元数据一致；离线解包 |
| v0.4.3 稳定 | Nmrc.Desktop.exe | 192,608,484 | 本地字节与 GitHub digest 一致；与安装器中提取 EXE 一致；展开 .NET bundle |
| v0.4.3 稳定 | installer-0.4.3.json、latest.json | 172、130 | 匿名下载，digest 一致；只有版本/文件名/大小/摘要 |
| v0.4.1 预发行 | Nmrc.Desktop.exe | 192,604,388 | 本地字节与 GitHub digest 一致；展开 .NET bundle |
| v0.4.1 预发行 | latest.json | 130 | 匿名下载，digest 一致 |

发行标题/说明/附件元数据也进行了脱敏扫描，没有凭据命中。两个大 EXE 使用本地已存在、与 GitHub SHA-256 完全相同的字节检查，未声称又从公网完整下载两遍。

安装器用 innounp 2.72.0 **离线解包，没有运行安装器**；工具下载核对发布仓库 Git blob。内部只有 `{app}/Nmrc.Desktop.exe` 和安装逻辑，没有 `config.json`、`.device.json`、本地数据库、`.dev.vars` 或个人恢复备份。两个 EXE 各有 529 个 bundle 条目；JSON 仅 runtimeconfig 和 deps，未发现设备配置或个人凭据。逐项精确检查已知设备凭据，结果无命中。

## 3. 许可证与 MIT 可行性

**自有代码采用 MIT 有可行性；不能把整个仓库/安装包全部重新标为 MIT。** 审计时仅有草案，根包为 `UNLICENSED`；后续所有者已确认，现已启用[根目录 MIT](../LICENSE)。第三方例外保留；本次扫描不能代替完整版权链确认。

检查了两个 npm 锁文件（312 / 341 条外部包记录，含平台可选包），86 个 NuGet 包的 nuspec/随包原文、实际 bundle、jsQR、SVG/封面资源和安装工具。具体来源、例外与原文见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。

关键点：

1. MIT、Apache、BSD、ISC 等第三方组件保留自身许可和声明；不能仅放一份项目 MIT 就视为全部合规。[Apache 2.0 原文](https://licenses.nuget.org/Apache-2.0)对再分发有明确要求。
2. LGPL 的 sharp/libvips、MPL 的 lightningcss 属于构建/开发工具链，未进入本次静态网站、PWA 或桌面包。不能仅因锁文件含 LGPL 就断言自有代码必须 GPL；未来分发工具链或修改相应库时需另审。[MPL 官方 FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/)。
3. .NET bundle 实际含 `sni.dll`，对应 SQL Client SNI 4.4.0 的 Microsoft .NET Library **专有**条款。虽然允许在符合条件时再分发目标代码，它不是 MIT；其终端条款/版权等要求需在下一版本发行前明确处理，不能简单覆盖成 MIT。
4. **现有 0.4.3 安装器仅打入 EXE，EXE 中也未带完整 LICENSE/NOTICE 文件。** 本次已把 NuGet、运行时、QRCoder 原文补录到仓库，官网补上 Feather 声明；但这不会修好旧安装包。下次必须以新版本号补齐用户可查阅且内置更新后仍有效的声明，不能覆盖不可变 0.4.3 附件。
5. 品牌图和本地虚构演示封面与实际用户专辑缓存分开看待；历史截图含第三方界面和个人数据，不能统一授予 MIT。暂未发现竞品业务代码被引入的证据，不据此保证所有片段独创。

## 4. 依赖安全问题（新增发现，未自动升级）

实际 v0.4.3 的 `deps.json` 指向 **.NET / WindowsDesktop Runtime 8.0.6**。截至本次审计日期，.NET 8 已于 2026-11-10 结束支持，见 [Microsoft 支持表](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)。自行包含运行时的程序不能依赖用户更新系统运行库来修复它。

NuGet 官方源检查发现，实际包内的 `System.Security.Cryptography.Pkcs 8.0.1`（2 个公告）和 `System.Security.Cryptography.Xml 8.0.2`（12 个公告）命中安全公告，含 High。例如 [Microsoft Pkcs 公告](https://github.com/dotnet/runtime/security/advisories/GHSA-846f-f764-76mx)、[Microsoft Xml 公告](https://github.com/dotnet/runtime/security/advisories/GHSA-37gx-xxp4-5rgx)。**命中依赖版本不等于证实当前音乐遥控流程可被利用**；本轮未执行攻击性实验。下一次补丁应采用受支持运行时和已修复依赖，复测安装、原生传输及升级恢复，不改变现有更新协议。

官方 npm 安全源报告根工程 4 个 High 包条目（miniflare、sharp、undici、ws，包含依赖传播），官网 4 个 Moderate 包条目（astro、css-select、css-what、svgo，包含传播），不是 8 个独立漏洞。根工程主要涉及开发工具和旧 Node 路径，官网是静态构建工具，不能直接说正式 Worker/PWA 都有同等远程攻击面。原镜像不提供 audit，已改用官方源完成查询，未改项目 registry。未运行 `npm audit fix --force`，尤其没有接受其建议的 Astro 大版本降级。原始脱敏结果保留在忽略审计目录。

## 5. 对外文档与官网下载

本地完成以下准备，均未推送/部署：

- README 优先说明用途、实际支持范围、公开安装包、设备授权要求；开发运维内容下移，并明确历史记录不是当前安装要求。
- 官网 `/download` 只突出版本、系统要求、大小和下载按钮；SHA-256/字节数/未签名说明默认折叠，安装授权通过指南访问。移除私有仓库、索取安装包、更新 EXE 等内部发行细节。
- 安装指南、FAQ、页脚和隐私说明同步为公开 GitHub 安装包下载；首次授权仍如实说明。官网下载跳转 GitHub 的隐私处理单独说明。
- 下载直链已验证，沿用本仓库 Releases；未创建发行仓库、R2、下载代理或新管理系统。内置更新及云端 GitHub Token 均保持原样。
- 建议仓库简介：**“用手机网页遥控 Windows 音乐，跨网络连接、扫码配对、系统音量与定时暂停。”** 当前 GitHub description 为空，本轮不代为修改。

**远端默认分支 README 仍是旧 Node/Tunnel 阶段介绍**；本地修改并不代表 GitHub 首页已经更新。最终确认后再合入合适的主线、推送文档和官网；官网独立域名仍待确认，不能覆盖正式 PWA。

## 6. 朋友安装、授权及扫码检查

现有真实流程是：公开下载通用安装包 → 新电脑导入独立 `.device.json` → 客户端主动连接云端 → 生成 5 分钟一次性配对码 → 手机扫码 → 桌面核对确认 → 手机获得长期会话。不能宣传成“任何人下载后自动注册维护者云端”。

- `ClientConfig.Load/ImportEnrollment`：默认不带身份；隔离目录导入成功后写入独立身份及有效备份；已有身份、损坏身份、错误格式或其他云端地址不能被静默覆盖。
- 云端 `device()`：DeviceId + Token 校验及吊销检查；只知道文档里的 DeviceId 不够认证。
- `admin()`：维护默认关闭，不提供匿名设备注册；本轮没有临时开启正式维护入口或签发朋友真实身份。
- `beginPair/approvePair`：限时/限次、一次使用和桌面确认；长期 Cookie 为 HttpOnly，撤销会切断会话且阻止再次连接。
- 指令白名单、设备隔离、超时、去重和离线不积压仍保留；没有为了公开下载降低任何授权门槛。
- 配置目前是用户目录内明文 JSON，并未加 DPAPI。对“同一 Windows 用户下恶意程序无法读取”不做保证；见新增 [SECURITY.md](../SECURITY.md)。本轮未擅自更改凭据存储格式。

实际本地检查：桌面 **40 组通过**；Cloudflare 隔离 Miniflare **21 项通过**，覆盖两台电脑隔离、未授权访问、配对确认、尝试限制、吊销、离线、白名单、更新认证和代理凭据隔离。官网 Astro check 35 文件 0 错误/警告，5 页静态构建成功，13 个自动可访问性场景通过；下载页 5 种视口截图无横向溢出，另外验证 1440/390/320 下键盘展开、摘要默认隐藏和下载 URL。见 [页面证据](evidence/public-release-20261212/README.md)。

首次云测试因本工作区缺少 miniflare 未启动，按现有锁文件安装开发依赖后 21 项通过；未改锁文件或引入新运行时依赖。没有在维护者账号下重装现有客户端，未操作真实播放/音量，没有影响当前手机授权。**另一台朋友电脑的完整安装、SmartScreen 提示及 iPhone 扫码仍需朋友实际验证**；本轮没有假称完成。

## 7. 最终确认前的处理清单

1. **隐私处理决定**：是否要求从远端历史、旧分支/标签和自动源码包清除私人截图、邮箱及设备示例标识。若要求，先完整离线备份，再提供逐 ref 的清理预演、旧/新提交映射及标签影响清单，得到明确授权后才执行历史改写/强推，并评估 GitHub 缓存清除；本轮没有做这些操作。若接受历史公开，应明确记录接受范围。不要只删除当前文件就称历史已干净。
2. **发行补丁**：处理受支持运行时、安全依赖、完整第三方声明及 SNI 分发要求，按新版本号构建并验证；沿用现有 GitHub Release/内置更新方式，不替换旧附件。不必为此建设新服务。
3. **MIT 决定**：确认权利范围与署名，决定是否启用草案；保留第三方例外，之后再更新根许可证及包元信息。公开可见与开源许可证不是同一操作。
4. **外部操作确认**：最终确认后才推送适合公开的分支、更新仓库简介和官网；不改变正式 PWA/生产云配置。仓库当前已经公开这一状态需要所有者知悉，不由 Agent 自动改回私有。

已删除、过期、未抓取的远端对象/日志，平台缓存及第三方下载副本不在可证明范围内。本报告给出已检查内容和明确缺口，**不是绝无凭据或版权风险的保证**。
