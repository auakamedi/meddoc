import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  base: '/admin/',
  plugins: [
    tailwindcss(),
    react()
  ],
  build: {
    outDir: '../public/admin',
    emptyOutDir: true
  },
  server: {
    port: 3001,
    proxy: {
      '/css/action-cards.v1.css': 'http://localhost:3000',
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true
      }
    }
  }
})
