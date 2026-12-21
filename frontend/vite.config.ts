import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The build goes into the Python app, which serves it at /static/ui/ (and its index.html at /).
export default defineConfig({
  base: '/static/ui/',
  plugins: [react()],
  build: { outDir: '../app/static/ui', emptyOutDir: true, chunkSizeWarningLimit: 1000 },
  server: { proxy: { '/api': 'http://127.0.0.1:8000' } },
});
