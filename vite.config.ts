import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The server serves what `npm run build` puts into dist. With `npm run dev` the pages come from Vite
// and the answers from a server started with PUBLIC_URL=http://localhost:5173.
export default defineConfig({
  root: 'web',
  build: { outDir: '../dist', emptyOutDir: true },
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8080' } },
})
