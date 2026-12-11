import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  define: { __CLOUD_RELAY__: JSON.stringify(mode === 'cloud') },
  plugins: [{
    name: 'cloud-cookie-entry',
    transformIndexHtml(html) {
      // Cloud sockets require authenticated cookies before upgrading. Legacy
      // builds retain their early socket and installation behavior unchanged.
      return mode === 'cloud' ? html.replace(/<script>[\s\S]*?<\/script>/, `<script>
        try {
          if (localStorage.getItem('nmrc.bindingToken') === '@cookie') {
            window.__nmrcEarlySocketAt = Date.now();
            window.__nmrcEarlySocket = new WebSocket(location.origin.replace(/^http/, 'ws') + '/ws', 'nmrc.v1');
            window.__nmrcEarlySocket.onerror = function () { window.__nmrcEarlySocket.close(); };
          }
        } catch (_) {}
      </script>`) : html;
    },
  }],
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
    outDir: mode === 'cloud' ? 'dist-cloud' : 'dist',
    // PWA 资源需长期缓存
    assetsInlineLimit: 4096,
  },
}));
