import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@widget': fileURLToPath(new URL('../widget/src', import.meta.url)),
    },
  },
  test: {
    environment: 'happy-dom',
    // The size of the e2e tests. The default of 1024 px starts with the menu and the customer panel closed.
    environmentOptions: { happyDOM: { width: 1536, height: 864 } },
    globals: true,
    setupFiles: ['tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    // Multi-step UI flows (user-event walks through whole dashboards) take
    // several seconds each when every file runs in parallel on a busy
    // runner; the 5 s default made them time out there.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/main.tsx', 'src/**/*.d.ts', 'src/env.d.ts'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 70,
        statements: 80,
      },
    },
  },
});
