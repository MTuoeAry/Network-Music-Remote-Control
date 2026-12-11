# 桌面依赖许可原文（审计补录）

**当前状态**：此目录保留 0.4.3 审计原文作为历史依据，另新增 Windows SDK 许可。0.4.4 实际适用的版本与原文由 `scripts/generate-desktop-notices.mjs` 收集并嵌入客户端；完整当前声明见 [THIRD-PARTY-NOTICES.txt](../../apps/desktop/Assets/THIRD-PARTY-NOTICES.txt)，在“设置 → 开源许可”可直接阅读。新包不再包含 SNI。以下“尚未补齐”描述的是原 0.4.3，不能用于判断本地 0.4.4。

这些文本从本机 NuGet 缓存中与当前 `project.assets.json` 对应的包直接复制，未改动原文。按 SHA-256 去重后的文件使用摘要前缀命名，完整摘要及包名映射见 [index.json](index.json)。

另外保留：

- `QRCoder-1.6.0-MIT.txt`：来自该包 nuspec 指定提交的 `LICENSE.txt`。
- `NET-8.0.6-MIT.txt`、`NET-8.0.6-THIRD-PARTY-NOTICES.txt`：实际稳定包嵌入的 .NET runtime 版本对应声明。
- `WindowsDesktop-8.0.6-MIT.txt`：对应的 Windows Desktop runtime 声明。

这是源码仓库中的补录，**尚未改变已发布安装包、内置更新 EXE 或打包脚本**。旧包不含完整许可文本；下一次版本化发行需要把适用原文放入用户可查阅、安装和内置更新均能保留的位置，同时检查 SNI 的专有分发要求。不要替换原有 0.4.3 附件或仅更改旧元数据冒充已经补齐。

这些文件属于各自权利人，保留原许可，不受 Orange Remote 拟采用的 MIT 覆盖。
