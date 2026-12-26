import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/** The app's own style file goes behind the loading mark in the page, so that the mark is drawn without waiting for it. */
const styleBehindMark: Plugin = {
  name: 'omni-style-behind-mark',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler: (html) => {
      const links = html.match(/ *<link rel="stylesheet"[^>]*>\n?/g) ?? [];
      const page = links.reduce((rest, link) => rest.replace(link, ''), html);
      return page.replace('</body>', () => `${links.join('')}  </body>`);
    },
  },
};

export default defineConfig({
  base: '/app/',
  build: {
    rollupOptions: {
      // All icons in one file: alone, each is a file of 1 KB, and a screen asked for forty of them.
      output: { manualChunks: (id) => (id.includes('/lucide-react/') ? 'icons' : undefined) },
    },
  },
  plugins: [react(), tailwindcss(), styleBehindMark],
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
