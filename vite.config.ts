import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  build: { target: 'es2022', chunkSizeWarningLimit: 850 },
  server: { host: '0.0.0.0', port: 3000, strictPort: true },
})
