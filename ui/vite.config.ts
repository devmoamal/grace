import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Grace UI build. The production bundle is served by grace-server from
// ui/dist at `/`; in development Vite proxies `/api` to a local server.
export default defineConfig({
  base: '/',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
