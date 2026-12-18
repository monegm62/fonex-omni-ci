import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    lib: {
      entry: 'src/index.ts',
      name: 'FonexOmniWidget',
      fileName: 'fonex-omni-widget',
      formats: ['es', 'iife'],
    },
  },
});
