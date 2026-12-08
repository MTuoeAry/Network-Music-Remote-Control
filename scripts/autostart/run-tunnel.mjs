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
 * 用法：
 *   node scripts/autostart/run-tunnel.mjs [--cloudflared <exe>] [--name <隧道名>]
 *                                         [--config <config.yml>] [--protocol <http2|quic>]
 *                                         [--log <path>]
 */

import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
/** 退避上限。 */
const MAX_DELAY_MS = 30_000;

let attempt = 0;

function spawnTunnel() {
  const startedAt = Date.now();
  log(`启动隧道 name=${tunnelName} protocol=${protocol} config=${configPath}`);

  const child = spawn(
    cloudflared,
    // 注意顺序：标志必须在 run 与隧道名之前
    ['tunnel', '--config', configPath, '--no-autoupdate', '--protocol', protocol, 'run', tunnelName],
    {
      cwd: root,
      // 会话 0 没有控制台，输出写进日志文件
      stdio: ['ignore', fd, fd],
      windowsHide: true,
    },
  );

  child.on('error', (err) => {
    log(`启动失败：${err.message}`);
  });

  child.on('exit', (code, signal) => {
    const ranMs = Date.now() - startedAt;
    log(`隧道退出 code=${code} signal=${signal ?? '-'} 运行了 ${Math.round(ranMs / 1000)}s`);

    if (ranMs > STABLE_MS) attempt = 0;
    attempt++;
    const delay = Math.min(2000 * 2 ** (attempt - 1), MAX_DELAY_MS);
    log(`将在 ${Math.round(delay / 1000)}s 后重启（第 ${attempt} 次）`);
    setTimeout(spawnTunnel, delay);
  });
}

spawnTunnel();
