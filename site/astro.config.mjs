import { defineConfig } from 'astro/config';

// Set only after the independent website domain is confirmed. The PWA origin
// must never become the website's canonical address or deployment target.
const siteUrl = process.env.SITE_URL?.trim();
if (siteUrl) {
  const url = new URL(siteUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('SITE_URL 必须是独立官网的 HTTPS 域名根地址。');
  }
  if (['music.orangestar.asia', 'orange-remote-staging.orangestar.asia'].includes(url.hostname)) {
    throw new Error('SITE_URL 不能使用现有手机遥控器域名。');
  }
}

// 静态站点：全部页面在构建期生成，产物可直接部署到任意静态托管。
// 不使用任何运行时服务端能力，避免为官网引入额外运维成本。
export default defineConfig({
  site: siteUrl || undefined,
  // Internal links currently target the domain root; subpath hosting is not configured.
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
