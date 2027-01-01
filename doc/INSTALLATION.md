# 安装、更新与少量分享

当前稳定版 **0.5.1**。正式手机入口为 <https://music.orangestar.asia/>。

更新后，若手机上还开着旧版遥控器，请用原浏览器刷新一次，保留现有授权。从此版本起，页面回到前台时会检查更新，新版就绪后可点「刷新使用新版遥控器」。

**0.5.0** 支持新电脑首次自动登记，并新增同网自动直连与网易云队列点歌、进度和模式控制。旧版本可继续通过“设置 → 检查更新”升级，无需重新导入设备文件或绑定手机。验证见[测试记录](TESTING.md)。

## 日常使用

1. 从[官方 GitHub Release](https://github.com/MTuoeAry/Network-Music-Remote-Control/releases/tag/v0.5.1) 下载 `OrangeRemote-Setup-0.5.1.exe`，按默认选项安装。程序和运行所需组件一起提供，安装到当前用户目录，无需另外配置 .NET、Node、Tunnel 或管理员 PowerShell。
2. 新电脑首次启动时自动连接，连接成功后显示二维码。失败时检查网络再重试，保留本机配置。已有配置会自动沿用。仅在需要恢复原身份且有原授权文件时，勾选安装器的恢复选项，选择这台电脑原来的 `*.device.json`。
3. 用手机扫描二维码（需要更换可在“设备管理”重新生成，旧码立即作废），并在电脑上核对确认。配对码一次有效；绑定后日常使用原主屏幕图标，不需要反复配对。

桌面/开始菜单快捷方式名为 **Orange Remote**。关闭窗口会留在托盘运行，完全退出使用“设置 → 退出客户端”。开机启动在设置中调整。

更新使用“设置 → 检查更新 → 安装并重启”，会校验版本、大小和 SHA-256，并保留失败恢复机制。卸载可从 Windows 的应用列表执行；**配置和手机授权默认保留**，重新安装后继续沿用。

位置：

- 程序：`%LOCALAPPDATA%\Programs\Orange Remote\Nmrc.Desktop.exe`
- 配置及身份备份：`%APPDATA%\Nmrc\config.json`、`config.json.bak`
- 定时记录：`%APPDATA%\Nmrc\sleep-timer.txt`
- 更新工作文件：`%LOCALAPPDATA%\Nmrc\updates`

朋友可自行下载同一份安装包，每台新电脑会单独登记。连接失败时保留待登记文件，稍后重试。卸载前先完全退出客户端并稍等几秒。切勿分享授权文件、本机配置、备份或待登记文件。

## 维护者的例外操作（手工签发或撤销电脑）

使用已有 Cloudflare 登录及安全本地保存的维护凭据。凭据只放环境或忽略文件，不能粘进聊天、日志、命令参数或仓库。以下是维护操作，朋友不需要执行。

临时开放维护（不修改正式配置文件的默认关闭状态）：

```powershell
npx wrangler deploy --config apps/cloud/wrangler.production.jsonc --var MAINTENANCE_ENABLED:true
```

从安全本地环境设置 `NMRC_CLOUD_ADMIN_TOKEN`，并明确启用本次正式操作：

```powershell
$env:NMRC_ALLOW_PRODUCTION = 'CONFIRMED'
node scripts/cloud-admin.mjs enroll --url https://music.orangestar.asia --name '朋友的电脑' --out .temp/friends/friend.device.json
```

只有签发成功的文件才可私下交付。工具拒绝覆盖已有输出，避免无意重复登记。需要撤销整台电脑时，使用它的原授权文件：

```powershell
node scripts/cloud-admin.mjs revoke-device --url https://music.orangestar.asia --file .temp/friends/friend.device.json
```

**无论成功或失败，都要在维护流程的 finally 中部署默认关闭配置，并确认原维护凭据也只能得到 404：**

```powershell
npx wrangler deploy --config apps/cloud/wrangler.production.jsonc
Remove-Item Env:NMRC_CLOUD_ADMIN_TOKEN -ErrorAction SilentlyContinue
Remove-Item Env:NMRC_ALLOW_PRODUCTION -ErrorAction SilentlyContinue
```

不把整个自己的 `%APPDATA%\Nmrc` 文件夹打包给朋友。新授权文件只用于该电脑；失去该文件也不应静默覆盖电脑现有身份。

## 构建与验证

```powershell
npm run package:desktop:update
# 构建机安装 Inno Setup 7.1.1；不在运行软件的电脑上增加运行依赖。
$env:ISCC_PATH = '构建机上 ISCC.exe 的完整路径'
npm run package:desktop:installer
```

产物在 `artifacts/desktop-release/<版本>/`，版本元数据与安装包摘要在其上级目录。已生成的版本不覆盖，修改后使用新版本号。手动 GitHub 工作流会生成更新 EXE、安装包和两份元数据，先存为 Draft；实际验证后再设为稳定最新版。

本次已验证：真实 0.3.2 → 0.4.1 内置更新；0.4.3 安装、卸载、重装与自启路径迁移；原身份/偏好保留；首次授权导入与独立云端连接；撤销后拒绝；手机正式主屏幕打开即用。文件选择框已实际检查，导入验证调用同一业务入口；其他电脑的完整手动安装、其他 DPI 与长期使用按自然反馈补充。安装包当前没有发行代码签名，暂未做商店分发。
