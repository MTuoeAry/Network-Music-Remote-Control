import { defineConfig } from 'astro/config';
import { fileURLToPath } from 'node:url';

// 只在候选站替换内页布局。沿用现有路由内容、问答、下载信息及交互脚本。
export default defineConfig({
  srcDir: './preview',
  publicDir: './preview/public',
  outDir: './preview/dist',
  cacheDir: './node_modules/.astro-hero',
  devToolbar: { enabled: false },
  integrations: [{
    name: 'preview-pages',
    hooks: {
      'astro:config:setup'({ injectRoute }) {
        for (const name of ['download', 'guide', 'privacy', 'changelog', '404']) {
          injectRoute({ pattern: '/' + name, entrypoint: './src/pages/' + name + '.astro' });
        }
      },
    },
  }],
  vite: {
    resolve: {
      alias: { '../layouts/BaseLayout.astro': fileURLToPath(new URL('./preview/InnerLayout.astro', import.meta.url)) },
    },
  },
});
