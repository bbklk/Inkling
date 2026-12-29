import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

// The API and the event stream are same-origin in production. In development the
// browser Host and Origin are passed through untouched so the session cookie and
// the CSRF origin check behave exactly as they do behind the deployed entry.
const api = process.env.INKLING_API ?? 'http://127.0.0.1:18080'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@contract': fileURLToPath(new URL('../contracts/index.ts', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/events': { target: api.replace(/^http/, 'ws'), ws: true, changeOrigin: false },
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: true,
    proxy: {
      '/api': { target: api, changeOrigin: false },
      '/events': { target: api.replace(/^http/, 'ws'), ws: true, changeOrigin: false },
    },
  },
  build: { target: 'es2022', sourcemap: false },
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
})
