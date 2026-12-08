# 部署指南

面向把后端与移动端 PWA 部署到公网、供真实手机跨网使用的运维人员。

> **生产部署必须使用自有域名 + HTTPS/WSS**。验证阶段使用的 cloudflared
> 免注册临时隧道**不具备可用性保证**，实测存在 429 限流、帧丢失与跨境高延迟，
> 不能作为验收或生产环境（见 [测试记录 1.3](TESTING.md#13-20-次稳定性测试已执行未达标)）。

---

## 1. 部署前必须满足的条件

| 条件 | 说明 |
| --- | --- |
| 公网服务器 | 境内 VPS 或云主机，建议 1 核 2 GB 起；单进程 Node，无需容器编排 |
| 域名 | 已完成 **ICP 备案**（境内主机强制），解析到服务器 |
| HTTPS 证书 | 免费 DV 证书即可（Caddy 可自动签发，需 80/443 放通） |
| 出站网络 | 服务器无需公网入站端口映射给客户端；**客户端主动出站**连服务器 |
| 端口 | 仅需 80（证书签发/跳转）与 443（HTTP + WebSocket 同端口） |

**为什么必须 HTTPS**：PWA 的 Service Worker、`crypto.randomUUID`、添加到主屏幕
都要求在安全上下文（secure context）下运行；`http://` 局域网地址在手机上无法安装 PWA。

---

## 2. 构建产物

在仓库根目录执行：

```bash
npm install
npm run build          # 构建 protocol / server / web
```

产物：

| 产物 | 路径 |
| --- | --- |
| 后端 | `apps/server/dist/` |
| 移动端 PWA | `apps/web/dist/`（含 `sw.js`、`manifest.webmanifest`） |
| 协议包 | `packages/protocol/dist/`（后端运行时依赖） |

服务器上只需要：`apps/server/dist`、`apps/web/dist`、`packages/protocol/dist`、
`node_modules`（或重新 `npm ci --omit=dev`）。桌面客户端不部署在服务器上。

---

## 3. 环境变量

| 变量 | 必填 | 示例 | 说明 |
| --- | --- | --- | --- |
| `NMRC_PUBLIC_BASE_URL` | **是** | `https://music.example.com` | 二维码里拼装的移动端地址，必须是用户可访问的 HTTPS 域名 |
| `NMRC_REGISTRATION_TOKEN` | **是** | 32 字节随机串 | 设备注册令牌；**为空则拒绝一切注册**。泄露等于任何人可注册设备 |
| `NMRC_PORT` | 否 | `8787` | 监听端口，默认 8787 |
| `NMRC_HOST` | 否 | `127.0.0.1` | **生产建议只监听 127.0.0.1**，由反向代理对外 |
| `NMRC_DB_PATH` | 否 | `/var/lib/nmrc/nmrc.sqlite` | SQLite 路径，务必放在持久化目录 |
| `NMRC_WEB_ROOT` | 否 | `/srv/nmrc/web` | 设置后由后端同源托管 PWA；**推荐设置**，隧道/反代只需暴露一个端口 |
| `NMRC_COVER_CACHE` | 否 | `200` | 封面缓存条数上限，默认 200 |

生成注册令牌：

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

> 令牌只用于桌面端**首次注册**。已注册客户端的长期凭证存在
> `%APPDATA%\Nmrc\config.json`，与注册令牌无关。
> 轮换注册令牌不会使已注册设备失效。

---

## 4. 反向代理

后端同时提供 HTTP 与 WebSocket（`/ws`），**必须在同一域名同一端口**，
否则 PWA 的同源假设与二维码地址都会失效。

### 4.1 Caddy（推荐，自动 HTTPS）

```caddyfile
music.example.com {
    encode zstd gzip

    # 静态资源可长缓存，sw.js 与 index.html 必须每次校验
    @assets path /assets/*
    header @assets Cache-Control "public, max-age=31536000, immutable"

    reverse_proxy 127.0.0.1:8787
}
```

Caddy 默认转发 `Upgrade`/`Connection` 头，WebSocket 无需额外配置。

### 4.2 Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name music.example.com;

    ssl_certificate     /etc/letsencrypt/live/music.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/music.example.com/privkey.pem;

    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;

        # WebSocket 升级必需
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # 心跳为 25 秒一次；读超时需明显大于它，否则空闲连接被误断
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }
}

server {
    listen 80;
    server_name music.example.com;
    return 301 https://$host$request_uri;
}
```

> **`proxy_read_timeout` 是最常见的坑**：小于心跳间隔会导致手机端反复
> 「正在重连」。默认 60s 尚可用，但建议 120s。

---

## 4.3 Cloudflare Named Tunnel（固定入口）

适合「家里电脑没有公网 IP、也不想备案」的场景：入口域名固定，手机可以把它添加到主屏幕，
不必每次重新扫码。

**与临时隧道（`trycloudflare.com`）的区别**

| 项 | 临时隧道 | Named Tunnel |
| --- | --- | --- |
| 域名 | 每次重启都变 | 固定，如 `music.example.com` |
| 账号 | 不需要 | 需要 Cloudflare 账号 + 已托管域名 |
| 稳定性 | 有 429 限流、无可用性保证 | 有 SLA 的正常隧道 |
| 延迟 | 跨境边缘 | **同样跨境**，固定域名不降低延迟 |

> 重要：固定域名解决的是「入口稳定」，不是「延迟」。1 秒余量仍取决于网络路径。

**前提**

1. 域名注册并审核通过；
2. 域名添加到 Cloudflare，NS 已切换，面板显示 **Active**；
3. 已执行 `cloudflared tunnel login` 并在浏览器中授权该 zone。

**配置（一条命令）**

```powershell
# 登录：浏览器中选中你的域名并授权
cloudflared tunnel login

# 创建隧道 + 写配置 + 加 DNS
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup-named-tunnel.ps1 `
  -Hostname music.example.com -TunnelName nmrc-orangestar -LocalPort 8787
```

脚本会：创建（或复用）隧道、备份并写入 `%USERPROFILE%\.cloudflared\config.yml`、
执行 `tunnel route dns`。它**不会**安装系统服务，也**不会**自动启动隧道。

**启动**

```bash
cloudflared tunnel run nmrc-orangestar
npm run start:server -- --public-url https://music.example.com
```

开机自启（需要管理员权限，会写入 Windows 服务）：

```powershell
cloudflared service install
```

**切换到固定域名后必须做的事**

1. 后端用新的 `--public-url` 启动（二维码里的地址才会变）；
2. **手机需要重新扫一次码**：绑定令牌按「源」存在 localStorage，换域名等于换站点；
3. 新域名下重新「添加到主屏幕」，之后即可作为固定入口；
4. 旧隧道可保留一段时间做回滚。

**验证**

```bash
curl -s https://music.example.com/api/health
curl -s -o /dev/null -w "%{http_code}\n" https://music.example.com/
```

**安全**

- `%USERPROFILE%\.cloudflared\cert.pem` 与 `<tunnel-id>.json` 是账号级凭据，**不得提交到仓库**；
- 后端仍只监听 `127.0.0.1:8787`，公网只暴露 443；
- 注册令牌与设备凭证不随隧道走，隧道只做传输层。

---

## 5. systemd 服务

`/etc/systemd/system/nmrc.service`：

```ini
[Unit]
Description=NMRC relay server
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=nmrc
Group=nmrc
WorkingDirectory=/srv/nmrc
Environment=NMRC_HOST=127.0.0.1
Environment=NMRC_PORT=8787
Environment=NMRC_PUBLIC_BASE_URL=https://music.example.com
Environment=NMRC_DB_PATH=/var/lib/nmrc/nmrc.sqlite
Environment=NMRC_WEB_ROOT=/srv/nmrc/web
EnvironmentFile=/etc/nmrc/registration-token.env
ExecStart=/usr/bin/node /srv/nmrc/server/dist/index.js
Restart=always
RestartSec=3

# 基础加固
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/nmrc

[Install]
WantedBy=multi-user.target
```

`/etc/nmrc/registration-token.env`（权限 `600`，属主 `root`）：

```
NMRC_REGISTRATION_TOKEN=<随机串>
```

启用：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now nmrc
sudo systemctl status nmrc
curl -s https://music.example.com/api/health
```

目录准备：

```bash
sudo useradd --system --home /srv/nmrc --shell /usr/sbin/nologin nmrc
sudo mkdir -p /srv/nmrc /var/lib/nmrc
sudo cp -r apps/server/dist /srv/nmrc/server-dist && sudo mv /srv/nmrc/server-dist /srv/nmrc/server
sudo cp -r apps/web/dist /srv/nmrc/web
sudo cp -r packages/protocol/dist /srv/nmrc/packages-protocol
sudo chown -R nmrc:nmrc /srv/nmrc /var/lib/nmrc
```

> `dist` 内的 ESM 导入使用相对路径，`packages/protocol` 需保持与
> `node_modules/@nmrc/protocol` 的解析关系。最省事的做法是：**在服务器上直接
> `npm ci --omit=dev` 后运行 `node apps/server/dist/index.js`**，不要手工搬动目录。

---

## 6. 数据与备份

- 所有状态：设备、一次性绑定凭证、绑定关系、封面缓存，均在单个 SQLite 文件。
- 播放状态**不落库**，只存在内存（最近一帧），重启即丢失、由客户端重连后重报。
- WAL 模式开启，会产生 `-wal`、`-shm` 文件。

**一致性备份**（不要直接 `cp` 正在写入的 db）：

```bash
sqlite3 /var/lib/nmrc/nmrc.sqlite ".backup '/var/backups/nmrc-$(date +%F).sqlite'"
```

建议每日一次并保留 7 天。恢复时停服务 → 覆盖文件 → 删除残留 `-wal`/`-shm` → 启动。

**清理策略**：过期绑定凭证在每次生成二维码时清理；封面按写入时间保留最近
`NMRC_COVER_CACHE` 条（默认 200），每 10 分钟检查一次。

---

## 7. 安全要点

| 项 | 做法 |
| --- | --- |
| 注册接口 | 必须配置 `NMRC_REGISTRATION_TOKEN`；令牌通过 `Authorization: Bearer` 传递 |
| 监听地址 | 生产只监听 `127.0.0.1`，由反代对外；不要直接暴露 8787 |
| 凭证存储 | 设备令牌、绑定令牌、一次性绑定码均只存 SHA-256 摘要 |
| 绑定码 | 一次性、5 分钟过期；重新生成会立即作废旧码 |
| 指令 | 白名单校验、30 秒防重放、每绑定 10 次/秒令牌桶限流 |
| 授权撤销 | 撤销后立即断开该移动端连接并拒绝其后续指令 |
| 传输 | 全链路 HTTPS/WSS；HSTS 建议在反代开启 |
| 防火墙 | 仅放通 22/80/443；数据库目录不对公网 |
| 日志 | 不记录令牌与绑定码明文；客户端诊断日志只写本机 `%TEMP%` |

---

## 8. 容量与性能预期

- 单进程 Node + 内存映射，**连接数**是主要约束；播放状态只保留每设备最近一帧。
- 指令路径为纯转发 + JSON 序列化，单条开销可忽略；瓶颈在网络 RTT。
- 实测参考：同机 45–120 ms；跨境临时隧道 400–1900 ms（不代表生产）。
  境内同区域部署通常可做到 100 ms 量级。
- 未做正式压测前，不要对外承诺具体并发数；建议先在预发环境用
  `apps/server/test/stability-test.mjs` 对目标域名跑 20 次确认。

---

## 9. 上线后验收复测

```bash
# 1. 健康检查
curl -s https://music.example.com/api/health

# 2. 桌面端注册（首次，需注册令牌）
NMRC_REGISTRATION_TOKEN=<令牌> dotnet run --project apps/desktop

# 3. 客户端生成二维码，取绑定码后跑同机/跨网验证
node apps/server/test/verify-real-client.mjs <绑定码>            # 需后端在本机 8787
node apps/server/test/verify-tunnel.mjs music.example.com <绑定码>
node apps/server/test/verify-play-pause.mjs <绑定码> wss://music.example.com/ws

# 4. 20 次稳定性（验收硬指标）
node apps/server/test/stability-test.mjs music.example.com <绑定码> 20
```

> 绑定码一次性、5 分钟有效；每个脚本跑一次需重新生成。
> 稳定性测试脚本已内置心跳回应，可长时间运行。

**判定标准**：暂停 / 切歌 / 音量各 20 次，每项 ≥19 次在 1 秒内收到与实机一致的
真实状态。若某项未达标，先排查是否播放器侧状态回写节奏所致（见 TESTING 1.3），
不要通过提前返回状态来「凑」指标——那属于乐观更新，违反产品底线。

---

## 10. 升级与回滚

```bash
# 升级
git pull
npm ci && npm run build
sudo systemctl restart nmrc

# 回滚：切回上一个 tag/commit 后重建
git checkout <上一个版本>
npm ci && npm run build
sudo systemctl restart nmrc
```

协议版本不兼容时服务端会返回 `PROTOCOL_MISMATCH` 并断开，客户端需同步升级。
客户端与后端应尽量同版本发布；`PROTOCOL_VERSION` 变更必须同步修改三端。

---

## 11. 验收环境检查清单

- [ ] 域名已备案并解析到服务器
- [ ] 443 证书有效，`https://` 可访问且无证书告警
- [ ] `NMRC_REGISTRATION_TOKEN` 已配置且未写入仓库
- [ ] `NMRC_WEB_ROOT` 已指向 PWA 构建产物，手机可打开首页
- [ ] 反向代理已转发 `Upgrade`，`proxy_read_timeout` ≥ 120s
- [ ] 手机扫码绑定成功，添加主屏幕后再次打开仍保持绑定
- [ ] 手机切到蜂窝网，仍能控制电脑并收到真实状态
- [ ] 20 次稳定性测试达到每项 ≥19/20
- [ ] SQLite 每日备份任务已生效，并能成功恢复
