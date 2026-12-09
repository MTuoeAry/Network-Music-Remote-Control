/**
 * 开机自启用的隧道启动器（计划任务 NMRC-Tunnel 调用它）。
 *
 * 为什么需要：
 * - cloudflared 的参数位置很挑：`--config` / `--no-autoupdate` / `--protocol` 都属于 tunnel 命令，
 *   必须写成 `tunnel --config … --protocol http2 run <名字>`；写成 `tunnel run <名字> --config …`
 *   会被当成多余的位置参数而直接退出。集中写在这里，避免任务定义里再踩一次。
 * - 本网络 QUIC（UDP 7844）不稳定：预检会报 QUIC failed，连接一直重试、域名返回 1033。
 *   强制 http2 后连接立即建立（实测 4 条连接均为 protocol=http2）。
 * - 计划任务的「失败时重启」对手动启动的运行不生效，所以由本启动器自己守护：
 *   子进程退出后按退避重新拉起。
 *
 * 2026-12-09 补充（真机故障驱动）：
 * 开机后 Wi-Fi 可能处于「受限连接」，系统 DNS 不可用。此时 cloudflared 连边缘地址都解析不了，
 * 反复退出重启近两小时；桌面端连的是 127.0.0.1，界面上仍显示「已连接」，
 * 手机打开公网入口只会看到 Cloudflare 的 1033 错误页——看起来像「重启后手机就连不上了」。
 * 因此这里补三件事：
 * 1. 启动前先确认系统 DNS 可用；不可用就 flushdns 并退避等待，不空转拉起 cloudflared。
 * 2. 启动后按 cloudflared 自己的指标 `cloudflared_tunnel_ha_connections` 判断是否真的连上边缘；
 *    持续 90 秒为 0 就重启进程并 flushdns，而不是「进程活着就当隧道正常」。
 * 3. 日志写清「DNS 不可用」「已建立 N 条连接」「无连接重启」三种状态，便于事后定位。
 *
 * 用法：
 *   node scripts/autostart/run-tunnel.mjs [--cloudflared <exe>] [--name <隧道名>]
 *                                         [--config <config.yml>] [--protocol <http2|quic>]
 *                                         [--metrics <host:port>] [--log <path>]
 */

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookup } from 'node:dns/promises';
import { get } from 'node:http';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** 解析命令行参数。 */
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--cloudflared') args.cloudflared = argv[++i];
    else if (key === '--name') args.name = argv[++i];
    else if (key === '--config') args.config = argv[++i];
    else if (key === '--protocol') args.protocol = argv[++i];
    else if (key === '--metrics') args.metrics = argv[++i];
    else if (key === '--log') args.log = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const cloudflared =
  args.cloudflared ?? process.env.NMRC_CLOUDFLARED ?? 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe';
const tunnelName = args.name ?? process.env.NMRC_TUNNEL_NAME ?? 'nmrc-orangestar';
// 本网络 QUIC 不稳定（预检 QUIC failed、连接反复重试、域名 1033），默认强制 http2
const protocol = args.protocol ?? process.env.NMRC_TUNNEL_PROTOCOL ?? 'http2';
// 任务以 SYSTEM 运行时 USERPROFILE 指向 systemprofile，因此注册脚本会显式传入 --config
const configPath =
  args.config ??
  process.env.NMRC_TUNNEL_CONFIG ??
  join(process.env.USERPROFILE ?? '', '.cloudflared', 'config.yml');
const logPath = resolve(args.log ?? join(root, 'logs/tunnel.log'));

/**
 * cloudflared 的本地指标端口。
 * 固定端口是为了让守护进程能确定地问「现在有几条边缘连接」；
 * 不指定时 cloudflared 会在 20241–20245 之间随机挑一个，重启后端口会变。
 */
const metricsAddr = args.metrics ?? process.env.NMRC_TUNNEL_METRICS ?? '127.0.0.1:20247';

mkdirSync(dirname(logPath), { recursive: true });
const fd = openSync(logPath, 'a');

/** 写入一行带时间戳的日志。 */
function log(line) {
  writeSync(fd, `[${new Date().toISOString()}] ${line}\n`);
}

if (!existsSync(cloudflared)) {
  log(`找不到 cloudflared：${cloudflared}`);
  closeSync(fd);
  process.exit(1);
}
if (!existsSync(configPath)) {
  log(`找不到隧道配置：${configPath}`);
  closeSync(fd);
  process.exit(1);
}

/** 稳定运行超过该时长后重置退避。 */
const STABLE_MS = 60_000;
/** 进程退出后的重启退避上限。 */
const MAX_DELAY_MS = 30_000;
/** 系统 DNS 不可用时的重试间隔上限。 */
const MAX_DNS_DELAY_MS = 60_000;
/** 健康巡检间隔。 */
const HEALTH_INTERVAL_MS = 15_000;
/** 连续无边缘连接多久判定隧道不可用并重启。 */
const UNHEALTHY_RESTART_MS = 90_000;
/** 单次 DNS 检查超时。 */
const DNS_TIMEOUT_MS = 5_000;

/** 用来判断系统解析器是否可用的主机名（cloudflared 连边缘时同样要解析它）。 */
const DNS_PROBE_HOST = process.env.NMRC_TUNNEL_DNS_PROBE || 'region1.v2.argotunnel.com';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** 系统 DNS 是否可用。超时也算不可用——cloudflared 在那种环境下同样连不上。 */
async function dnsAvailable() {
  try {
    await Promise.race([
      lookup(DNS_PROBE_HOST),
      sleep(DNS_TIMEOUT_MS).then(() => {
        throw new Error('timeout');
      }),
    ]);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error?.code ?? error?.message ?? 'unknown' };
  }
}

/** 刷新系统 DNS 缓存。不需要管理员权限，失败只忽略。 */
function flushDns() {
  try {
    const child = spawn('ipconfig', ['/flushdns'], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => {});
  } catch {
    // 忽略：flush 只是尽力而为
  }
}

/** 读取 cloudflared 的 HA 连接数；指标不可用时返回 null。 */
function readHaConnections() {
  return new Promise((done) => {
    const req = get(`http://${metricsAddr}/metrics`, { timeout: 3000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        done(null);
        return;
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (body.length < 512 * 1024) body += chunk;
      });
      res.on('end', () => {
        const match = body.match(/^cloudflared_tunnel_ha_connections\s+(\d+)/m);
        done(match ? Number.parseInt(match[1], 10) : null);
      });
    });
    req.on('timeout', () => {
      req.destroy();
      done(null);
    });
    req.on('error', () => done(null));
  });
}

let child = null;
let attempt = 0;
let healthTimer = null;
let restarting = false;
let connectedAnnounced = false;
/** 首次观测到「0 条连接」的时间。 */
let zeroSince = null;

/** 停掉当前子进程，由 exit 回调负责重新拉起。 */
function stopChild(reason) {
  if (!child || restarting) return;
  restarting = true;
  log(`${reason}，重启 cloudflared`);
  if (healthTimer) {
    clearInterval(healthTimer);
    healthTimer = null;
  }
  try {
    child.kill();
  } catch {
    // 进程可能已退出
  }
}

/** 周期性检查隧道是否真的连上了边缘。 */
async function healthTick() {
  const count = await readHaConnections();
  if (count === null) return; // 指标还没起来或端口被占，交给进程存活状态兜底

  if (count > 0) {
    zeroSince = null;
    if (!connectedAnnounced) {
      connectedAnnounced = true;
      log(`隧道已建立 ${count} 条边缘连接`);
    }
    return;
  }

  connectedAnnounced = false;
  if (zeroSince === null) {
    zeroSince = Date.now();
    log('隧道当前 0 条边缘连接，开始计时');
    return;
  }
  if (Date.now() - zeroSince >= UNHEALTHY_RESTART_MS) {
    flushDns();
    stopChild('隧道 90 秒没有边缘连接');
  }
}

/** 启动前等待 DNS 可用；不可用就 flushdns 后重试，不空转拉起 cloudflared。 */
async function waitForDns() {
  let delay = 5_000;
  for (;;) {
    const result = await dnsAvailable();
    if (result.ok) return;

    flushDns();
    log(`系统 DNS 暂不可用（${result.reason}），${Math.round(delay / 1000)} 秒后重试；已刷新 DNS 缓存`);
    await sleep(delay);
    delay = Math.min(delay * 2, MAX_DNS_DELAY_MS);
  }
}

async function spawnTunnel() {
  await waitForDns();

  const startedAt = Date.now();
  log(`启动隧道 name=${tunnelName} protocol=${protocol} metrics=${metricsAddr} config=${configPath}`);

  child = spawn(
    cloudflared,
    // 注意顺序：标志必须在 run 与隧道名之前
    [
      'tunnel',
      '--config', configPath,
      '--no-autoupdate',
      '--protocol', protocol,
      '--metrics', metricsAddr,
      'run', tunnelName,
    ],
    {
      cwd: root,
      // 会话 0 没有控制台，输出写进日志文件
      stdio: ['ignore', fd, fd],
      windowsHide: true,
    },
  );

  connectedAnnounced = false;
  zeroSince = null;
  restarting = false;

  if (healthTimer) clearInterval(healthTimer);
  healthTimer = setInterval(() => {
    void healthTick();
  }, HEALTH_INTERVAL_MS);

  child.on('error', (err) => {
    log(`启动失败：${err.message}`);
  });

  child.on('exit', (code, signal) => {
    const ranMs = Date.now() - startedAt;
    log(`隧道退出 code=${code} signal=${signal ?? '-'} 运行了 ${Math.round(ranMs / 1000)}s`);

    if (healthTimer) {
      clearInterval(healthTimer);
      healthTimer = null;
    }
    child = null;
    restarting = false;
    zeroSince = null;
    connectedAnnounced = false;

    if (ranMs > STABLE_MS) attempt = 0;
    attempt++;
    const delay = Math.min(2000 * 2 ** (attempt - 1), MAX_DELAY_MS);
    log(`将在 ${Math.round(delay / 1000)}s 后重启（第 ${attempt} 次）`);
    setTimeout(() => {
      void spawnTunnel();
    }, delay);
  });
}

void spawnTunnel();
