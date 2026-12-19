import fs from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const MAC_BUILD_BASE = '/Volumes/LQ1000/build-cache.noindex/oc-asset-studio';
const USE_MAC_CACHE = process.platform === 'darwin' && fs.existsSync('/Volumes/LQ1000');
const OUT_DIR = process.env.OC_STUDIO_DIST_DIR || (USE_MAC_CACHE ? `${MAC_BUILD_BASE}/dist` : 'dist');
const CACHE_DIR = USE_MAC_CACHE ? `${MAC_BUILD_BASE}/vite-cache` : 'node_modules/.vite';

export default defineConfig({
  plugins: [react()],
  cacheDir: CACHE_DIR,
  build: {
    outDir: OUT_DIR,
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
