import { defineConfig } from 'astro/config';

// 本机 4399 与正式站使用同一份页面和资源，产物分开，预览禁止收录。
export default defineConfig({
  outDir: './preview/dist',
  cacheDir: './node_modules/.astro-hero',
  devToolbar: { enabled: false },
});
