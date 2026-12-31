import { spawnSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = fileURLToPath(new URL('../node_modules/astro/bin/astro.mjs', import.meta.url));
function build(...args) {
  const run = spawnSync(process.execPath, [cli, 'build', ...args], {
    cwd: root, stdio: 'inherit', env: { ...process.env, SITE_URL: '' },
  });
  if (run.error) throw run.error;
  if (run.status !== 0) process.exit(run.status ?? 1);
}

// 复用现有内页，两个构建均不写入正式站 dist。
build('--outDir', './preview/dist-base');
build('--config', 'astro.hero.config.mjs');
for (const file of ['_astro', 'brand', 'favicon.svg', 'guide', 'download', 'privacy', 'changelog', 'licenses', '404.html']) {
  cpSync(new URL('../preview/dist-base/' + file, import.meta.url),
    new URL('../preview/dist/' + file, import.meta.url), { recursive: true });
}
