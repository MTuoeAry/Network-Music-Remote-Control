# 公开下载页检查（本地，未部署）

2026-12-12，在 `codex/public-release-audit` 本地构建。页面与真实正式 GitHub Release 的版本化链接一致；演示不连接真实设备。

- [桌面首屏](download-desktop.png)
- [手机首屏](download-phone.png)
- [13 个自动可访问性场景、链接与交互检查](site-checks.json)
- [下载直链、键盘展开、隐藏摘要、触控尺寸与 3 种视口](download-checks.json)

额外 1440/1120/820/390/320 全页及校验区展开截图保留在本机忽略目录 `.temp/public-release-audit/site-shots/`。已人工查看桌面与手机全页，主要信息对齐，按钮有足够触控面积，长摘要在小屏换行，无横向溢出。SHA-256 默认收起；未展示更新 EXE 或内部发行代理机制。

安全与许可证结论见 [完整审计](../../PUBLIC_RELEASE_AUDIT.md)，这些页面检查不能替代发行安全处理或朋友电脑真机验收。
