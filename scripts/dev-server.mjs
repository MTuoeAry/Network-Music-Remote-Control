/**
 * 开发/内测用启动器。
 *
 * 为什么需要它：
 * - 文档里的 `NMRC_PORT=... node dist/index.js` 是 bash 语法，PowerShell 下直接失败；
 * - 仓库路径含空格时，未加引号的 `NMRC_WEB_ROOT=/path/My Project/...` 会被拆成两段，
 *   表现为「启动后静默退出」，很难排查；
 * - 相对路径的 SQLite 位置取决于当前目录，容易把数据库建到意外位置。
 *
 * 本启动器全部用程序设置环境变量与绝对路径，不经过 shell 解析，因此路径含空格也安全。
 *
 * 用法：
 *   npm run start:server
 *   npm run start:server -- --port 8899
 *   npm run start:server -- --public-url https://xxx.trycloudflare.com
 *   npm run start:server -- --token my-token --no-build
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 解析命令行参数；环境变量作为默认值，便于 CI 覆盖。 */
function parseArgs(argv) {
  const args = { build: false };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    switch (key) {
      case '--port':
        args.port = Number.parseInt(argv[++i], 10);
        break;
      case '--host':
        args.host = argv[++i];
        break;
      case '--public-url':
        args.publicUrl = argv[++i];
        break;
      case '--token':
        args.token = argv[++i];
        break;
      case '--db':
        args.db = argv[++i];
        break;
      case '--build':
        args.build = true;
        break;
      case '--no-build':
        args.build = false;
        break;
      case '--help':
      case '-h':
        console.log(`用法: node scripts/dev-server.mjs [选项]

  --port <n>          监听端口（默认 8787，或 NMRC_PORT）
  --host <addr>       监听地址（默认 127.0.0.1）
  --public-url <url>  扫码后手机访问的地址（默认 http://localhost:<port>）
  --token <token>     设备注册令牌（默认 dev-local-token；设为空字符串则禁用注册）
  --db <path>         SQLite 路径（默认 apps/server/data/dev.sqlite）
  --no-build          兼容参数（默认就不构建）
  --build             强制重新构建
`);
        process.exit(0);
      default:
        console.error(`未知参数: ${key}`);
        process.exit(1);
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const port = args.port ?? Number.parseInt(process.env['NMRC_PORT'] ?? '8787', 10);
const host = args.host ?? process.env['NMRC_HOST'] ?? '127.0.0.1';
const publicUrl = args.publicUrl ?? process.env['NMRC_PUBLIC_BASE_URL'] ?? `http://127.0.0.1:${port}`;
const token = args.token ?? process.env['NMRC_REGISTRATION_TOKEN'] ?? 'dev-local-token';
const dbPath = resolve(args.db ?? process.env['NMRC_DB_PATH'] ?? join(root, 'apps/server/data/dev.sqlite'));

const serverEntry = join(root, 'apps/server/dist/index.js');
const webRoot = join(root, 'apps/web/dist');
const webIndex = join(webRoot, 'index.html');

function fail(message, hint) {
  console.error(`\n[启动失败] ${message}`);
  if (hint) console.error(`           ${hint}`);
  process.exit(1);
}

if (!existsSync(join(root, 'node_modules'))) {
  fail('未安装依赖', '先在仓库根目录执行 npm install');
}

/** 需要构建时跑 npm run build；用 cwd 传路径，避免 shell 拼接空格。 */
function buildIfNeeded() {
  const missing = !existsSync(serverEntry) || !existsSync(webIndex);
  if (!missing && !args.build) return;

  if (missing || args.build) {
    console.log('[构建] 正在构建 protocol / server / web …');
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const result = spawnSync(npm, ['run', 'build'], {
      cwd: root,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    });
    if (result.status !== 0) fail('构建失败，请检查上面的报错');
  }

  if (!existsSync(serverEntry)) fail(`找不到后端产物: ${serverEntry}`);
  if (!existsSync(webIndex)) fail(`找不到移动端产物: ${webIndex}`, '检查 apps/web 是否构建成功');
}

/** 端口占用检查：提前给出明确原因，而不是等到 EADDRINUSE。 */
function assertPortFree() {
  return new Promise((resolvePromise) => {
    const probe = net.createServer();
    probe.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        fail(`端口 ${port} 已被占用`, '换一个端口：npm run start:server -- --port <其它端口>，或结束占用该端口的进程');
      }
      fail(`无法监听 ${host}:${port}：${err.message}`);
    });
    probe.once('listening', () => probe.close(() => resolvePromise()));
    probe.listen(port, host);
  });
}

buildIfNeeded();
await assertPortFree();

mkdirSync(dirname(dbPath), { recursive: true });

const env = {
  ...process.env,
  NMRC_PORT: String(port),
  NMRC_HOST: host,
  NMRC_PUBLIC_BASE_URL: publicUrl,
  NMRC_DB_PATH: dbPath,
  NMRC_WEB_ROOT: webRoot,
};
// 允许显式禁用注册（token 传空字符串）
if (token !== '') env.NMRC_REGISTRATION_TOKEN = token;
else delete env.NMRC_REGISTRATION_TOKEN;

console.log('');
console.log('  音乐遥控器 · 后端已启动');
console.log(`  本地地址   http://${host}:${port}`);
console.log(`  手机扫码   ${publicUrl}`);
console.log(`  静态资源   ${webRoot}`);
console.log(`  数据库     ${dbPath}`);
if (token === '') {
  console.log('  设备注册   已禁用（未设置 NMRC_REGISTRATION_TOKEN）');
} else {
  console.log('  设备注册   已启用（令牌来自参数/环境变量，勿提交到仓库）');
}
console.log('');

const child = spawn(process.execPath, [serverEntry], {
  cwd: root,
  env,
  stdio: 'inherit',
});

// 就绪探测：避免「进程退出码 0 但其实没监听」被当成启动成功。
// 典型历史问题：入口用 argv[1] 与 import.meta.url 比较，路径含空格时判断失败而静默退出。
let ready = false;
const healthUrl = `http://127.0.0.1:${port}/api/health`;
const deadline = Date.now() + 10_000;

const probeTimer = setInterval(async () => {
  if (child.exitCode !== null) return;
  try {
    const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
    if (res.ok && !ready) {
      ready = true;
      clearInterval(probeTimer);
      console.log('  健康检查   通过 /api/health');
      console.log('');
    }
  } catch {
    // 还没起来，继续等
  }

  if (!ready && Date.now() > deadline) {
    clearInterval(probeTimer);
    console.error('\n[启动失败] 进程存活但健康检查未通过，请检查上方日志');
    child.kill();
    process.exit(1);
  }
}, 300);

child.on('exit', (code) => {
  clearInterval(probeTimer);
  if (!ready) {
    console.error('\n[启动失败] 后端进程提前退出，未进入监听状态');
    console.error('           常见原因：端口被占用、数据库目录无写权限、构建产物不完整');
    process.exit(code === 0 || code === null ? 1 : code);
  }
  process.exit(code ?? 0);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
