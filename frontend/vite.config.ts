import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const BUILD_BASE = '/Volumes/LQ1000/build-cache.noindex/oc-asset-studio';

export default defineConfig({
  plugins: [react()],
  cacheDir: `${BUILD_BASE}/vite-cache`,
  build: {
    outDir: `${BUILD_BASE}/dist`,
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    host: '127.0.0.1',
    port: 5178,
    proxy: {
      '/api': 'http://127.0.0.1:8788',
      '/media': 'http://127.0.0.1:8788',
    },
  },
});
