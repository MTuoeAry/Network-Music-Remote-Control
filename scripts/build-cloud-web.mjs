import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
const output = resolve(import.meta.dirname, '../apps/web/dist-cloud');
const html = await readFile(resolve(output, 'index.html'), 'utf8');
const version = createHash('sha256').update(html).digest('hex').slice(0, 16);
const worker = await readFile(resolve(output, 'sw.js'), 'utf8');
if (!/const CACHE = [^;]+;/.test(worker)) throw new Error('Service Worker cache marker missing');
await writeFile(
  resolve(output, 'sw.js'),
  worker.replace(/const CACHE = [^;]+;/, `const CACHE = 'nmrc-cloud-${version}';`),
);
console.log('Cloud PWA has an independent versioned shell cache.');
