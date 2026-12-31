import { defineConfig } from 'astro/config';

// 本地候选首页单独构建。正式站继续使用 astro.config.mjs 和 src/pages。
export default defineConfig({
  srcDir: './preview',
  publicDir: './preview/public',
  outDir: './preview/dist',
  cacheDir: './node_modules/.astro-hero',
  devToolbar: { enabled: false },
});
