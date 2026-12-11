import { defineConfig } from 'astro/config';

// 静态站点：全部页面在构建期生成，产物可直接部署到任意静态托管。
// 不使用任何运行时服务端能力，避免为官网引入额外运维成本。
export default defineConfig({
  site: 'https://music.orangestar.asia',
  // 站点部署在子路径时改这里（例如 '/site/'），默认按域名根目录部署。
  base: '/',
  trailingSlash: 'ignore',
  build: {
    format: 'directory',
  },
  compressHTML: true,
  devToolbar: {
    enabled: false,
  },
});
