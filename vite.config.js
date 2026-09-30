import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    chunkSizeWarningLimit: 1200,   // three.js 本身约 700 kB
  },
  server: {
    port: Number(process.env.PORT) || 5173,
    strictPort: true,
  },
});
