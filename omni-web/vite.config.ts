import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: '/app/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@widget': fileURLToPath(new URL('../widget/src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_PROXY_API_TARGET || 'http://localhost:3000',
        changeOrigin: true,
      },
      // omni-ai behind the same `/ai/` prefix the dev nginx uses (prefix stripped).
      '/ai': {
        target: process.env.VITE_PROXY_AI_TARGET || 'http://localhost:8001',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ai/, ''),
      },
      '/flows': {
        target: process.env.VITE_PROXY_FLOWS_TARGET || 'http://localhost:8002',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/flows/, ''),
      },
    },
  },
});
