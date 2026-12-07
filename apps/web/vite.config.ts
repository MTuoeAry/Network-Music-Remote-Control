import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      // 开发时将 API 与 WebSocket 代理到本地后端
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: true },
      '/ws': { target: 'ws://127.0.0.1:8787', ws: true },
    },
  },
  build: {
    target: 'es2020',
    outDir: 'dist',
    // PWA 资源需长期缓存
    assetsInlineLimit: 4096,
  },
});
