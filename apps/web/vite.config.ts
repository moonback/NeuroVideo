import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const pkg = (p: string) => fileURLToPath(new URL(`../../packages/${p}`, import.meta.url));
const api = process.env.API_PROXY_TARGET ?? 'http://localhost:3000';

// Même origine en développement : le proxy transmet /api et /socket.io à l'API (cookies de session).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // Les paquets partagés sont consommés depuis leurs sources TypeScript (le dist CJS est pour Node).
      '@neurovideo/shared': pkg('shared/src/index.ts'),
      '@neurovideo/editor-core': pkg('editor-core/src/index.ts'),
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/socket.io': { target: api, ws: true, changeOrigin: false },
    },
  },
  build: { sourcemap: true, chunkSizeWarningLimit: 1500 },
});
