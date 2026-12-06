import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  root: 'src/web-demo',
  server: {
    port: 5173,
    proxy: {
      '/terminal': {
        target: 'ws://127.0.0.1:8081',
        ws: true
      }
    }
  },
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true
  }
})
