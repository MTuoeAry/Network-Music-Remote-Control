import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Keep the published metadata independent of a developer's local environment.
const result = spawnSync(process.execPath, [
  fileURLToPath(new URL('../node_modules/astro/bin/astro.mjs', import.meta.url)),
  'build',
], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, SITE_URL: 'https://orangestar.asia' },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
