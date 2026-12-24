import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// The Go server listens here during development; see `make dev`.
const backend = process.env.TRANSOM_BACKEND ?? 'http://127.0.0.1:7420'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      // web/embed.go embeds dist/, which must never be empty or the Go
      // build fails on a fresh checkout.
      name: 'keep-dist-placeholder',
      apply: 'build',
      closeBundle() {
        writeFileSync(resolve(import.meta.dirname, 'dist/.gitkeep'), '')
      },
    },
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // One chunk is fine: everything is served from the same binary.
    chunkSizeWarningLimit: 800,
  },
  // The highlighting worker loads grammars on demand, which needs module chunks.
  worker: { format: 'es' },
  // Finds the worker's dependencies at startup; found later, they reload the page.
  optimizeDeps: { entries: ['index.html', 'src/highlight/worker.ts'] },
  server: {
    proxy: { '/api': backend },
  },
})
