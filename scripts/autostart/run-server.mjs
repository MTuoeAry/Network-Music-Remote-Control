/**
 * 开机自启用的后端启动器（计划任务 NMRC-Server 调用它）。
 *
 * 为什么不让计划任务直接跑 dev-server.mjs：
 * - 计划任务在会话 0 运行，没有控制台，输出必须落到日志文件；
 * - 端口已被占用时应当「成功退出」，否则会与已有实例互相抢端口；
 * - 服务端依赖原生模块 better-sqlite3，它与 Node 的 ABI 绑定：
 *   本机 `H:\tools\node` 是 Node 24（ABI 137），而模块是按 Node 22（ABI 127）编译的，
 *   用错 Node 会直接启动失败。这里逐个探测候选 Node，选第一个能真正打开数据库的；
 * - 计划任务的「失败时重启」对手动启动的运行不生效（实测：退出码 0x1 也不重启），
 *   所以由本启动器自己守护：子进程意外退出后按退避重新拉起。
 *
 * 用法：
 *   node scripts/autostart/run-server.mjs [--public-url <url>] [--port <n>] [--log <path>] [--node <exe>]
 */

import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, writeSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** 解析命令行参数。 */
function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--public-url') args.publicUrl = argv[++i];
    else if (key === '--port') args.port = Number.parseInt(argv[++i], 10);
    else if (key === '--log') args.log = argv[++i];
    else if (key === '--node') args.node = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const port = args.port ?? 8787;
const publicUrl = args.publicUrl ?? 'https://music.orangestar.asia';
const logPath = resolve(args.log ?? join(root, 'logs/server.log'));

mkdirSync(dirname(logPath), { recursive: true });
const fd = openSync(logPath, 'a');

/** 写入一行带时间戳的日志。 */
function log(line) {
  writeSync(fd, `[${new Date().toISOString()}] ${line}\n`);
}

/** 端口是否已有服务在监听。 */
function isPortInUse(target) {
  return new Promise((resolvePromise) => {
    const socket = net.connect({ host: '127.0.0.1', port: target });
    const done = (inUse) => {
      socket.destroy();
      resolvePromise(inUse);
    };
    socket.setTimeout(800);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

/** 候选 Node：显式指定 → 环境变量 → 本机固定安装 → WorkBuddy 管理的各版本 → 当前进程。 */
function nodeCandidates() {
  const list = [];
  if (args.node) list.push(args.node);
  if (process.env.NMRC_NODE) list.push(process.env.NMRC_NODE);

  // 项目固定的 Node（scripts/autostart/install-node.ps1 安装），优先使用
  list.push('H:\\tools\\node22\\node.exe');
  list.push('H:\\tools\\node\\node.exe');

  // 任务以 SYSTEM 运行时 USERPROFILE 指向 systemprofile，因此同时扫描各用户目录
  const userRoots = new Set();
  if (process.env.USERPROFILE) userRoots.add(process.env.USERPROFILE);
  const usersDir = 'C:\\Users';
  if (existsSync(usersDir)) {
    for (const name of readdirSync(usersDir)) userRoots.add(join(usersDir, name));
  }

  for (const userRoot of userRoots) {
    const wbRoot = join(userRoot, '.workbuddy', 'binaries', 'node', 'versions');
    if (!existsSync(wbRoot)) continue;
    // 版本目录名形如 22.23.4-6，倒序优先尝试较新的
    for (const name of readdirSync(wbRoot).sort().reverse()) {
      list.push(join(wbRoot, name, 'node.exe'));
    }
  }

  list.push(process.execPath);
  return list.filter((item, index) => item && list.indexOf(item) === index);
}

/**
 * 该 Node 能否真正使用服务端依赖的原生模块。
 *
 * 必须真正打开一个内存库并执行查询：better-sqlite3 的原生绑定是首次实例化时才加载的，
 * 只 require 包名会假阳性（Node 24 能 require 成功，一开库就报 ABI 不匹配）。
 */
function canLoadSqlite(nodeExe) {
  const probe =
    'const D = require(process.argv[1]); const db = new D(":memory:"); db.prepare("select 1 as x").get(); db.close();';
  try {
    const result = spawnSync(
      nodeExe,
      ['-e', probe, join(root, 'node_modules', 'better-sqlite3')],
      { cwd: root, stdio: 'ignore', timeout: 20_000 },
    );
    return result.status === 0;
  } catch {
    return false;
  }
}

/** 选出第一个可用的 Node；都不行时返回 null。 */
function pickNode() {
  for (const candidate of nodeCandidates()) {
    if (candidate !== 'node' && !existsSync(candidate)) continue;
    if (canLoadSqlite(candidate)) return candidate;
    log(`跳过不兼容的 Node：${candidate}`);
  }
  return null;
}

if (await isPortInUse(port)) {
  log(`端口 ${port} 已在监听，跳过启动`);
  closeSync(fd);
  process.exit(0);
}

const nodeExe = pickNode();
if (nodeExe === null) {
  log('找不到能加载 better-sqlite3 的 Node：请用环境变量 NMRC_NODE 指定，或在仓库根目录执行 npm rebuild better-sqlite3');
  closeSync(fd);
  process.exit(1);
}

log(`启动后端 node=${nodeExe} public=${publicUrl} port=${port}`);

/** 稳定运行超过该时长后重置退避。 */
const STABLE_MS = 60_000;
/** 退避上限。 */
const MAX_DELAY_MS = 30_000;

let attempt = 0;

function spawnServer() {
  const startedAt = Date.now();

  const child = spawn(
    nodeExe,
    [join(root, 'scripts/dev-server.mjs'), '--public-url', publicUrl, '--port', String(port)],
    {
      cwd: root,
      // 子进程的输出直接写进日志文件（会话 0 没有控制台）
      stdio: ['ignore', fd, fd],
      windowsHide: true,
    },
  );

  child.on('error', (err) => {
    log(`启动失败：${err.message}`);
  });

  child.on('exit', async (code, signal) => {
    const ranMs = Date.now() - startedAt;
    log(`后端退出 code=${code} signal=${signal ?? '-'} 运行了 ${Math.round(ranMs / 1000)}s`);

    // 端口已被别的实例接管（例如有人手动启动了一个）：本启动器让位，正常退出
    if (await isPortInUse(port)) {
      log(`端口 ${port} 已被其他实例接管，本启动器退出`);
      closeSync(fd);
      process.exit(0);
    }

    if (ranMs > STABLE_MS) attempt = 0;
    attempt++;
    const delay = Math.min(2000 * 2 ** (attempt - 1), MAX_DELAY_MS);
    log(`将在 ${Math.round(delay / 1000)}s 后重启（第 ${attempt} 次）`);
    setTimeout(spawnServer, delay);
  });
}

spawnServer();
