import { spawnSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = fileURLToPath(new URL('../node_modules/astro/bin/astro.mjs', import.meta.url));
const run = spawnSync(process.execPath, [cli, 'build', '--config', 'astro.hero.config.mjs'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, SITE_URL: '' },
});
if (run.error) throw run.error;
if (run.status !== 0) process.exit(run.status ?? 1);

for (const file of ['brand', 'favicon.svg', 'licenses']) {
  cpSync(new URL('../public/' + file, import.meta.url),
    new URL('../preview/dist/' + file, import.meta.url), { recursive: true });
}
