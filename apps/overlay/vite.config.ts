import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const srcDir = fileURLToPath(new URL('./src', import.meta.url));
const sharedEntry = fileURLToPath(
  new URL('../../packages/shared/src/index.ts', import.meta.url),
);

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      { find: '@chudhud/shared', replacement: sharedEntry },
      { find: /^@\//, replacement: `${srcDir}/` },
    ],
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // Keep the browser's Host header so the server's Origin/Host guard sees
      // the same authority as the page (both localhost and 127.0.0.1 work).
      '/api': { target: 'http://127.0.0.1:31982', changeOrigin: false },
      '/assets': { target: 'http://127.0.0.1:31982', changeOrigin: false },
      '/ws': {
        target: 'ws://127.0.0.1:31982',
        ws: true,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: '../server/public',
    emptyOutDir: true,
  },
});
