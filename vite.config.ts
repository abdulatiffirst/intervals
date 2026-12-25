import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, relative } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** Writes sw.js with the exact list of files this build produced. */
function serviceWorker(): Plugin {
  let outDir = ''
  return {
    name: 'intervals-service-worker',
    apply: 'build',
    configResolved(config) { outDir = join(config.root, config.build.outDir) },
    closeBundle() {
      const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile() && f.name !== 'sw.js')
        .map((f) => '/' + relative(outDir, join(f.parentPath, f.name)).replaceAll('\\', '/'))
        .filter((f) => !f.includes('splash')).sort()
      const hash = createHash('sha256')
      for (const f of files) hash.update(f).update(readFileSync(join(outDir, f)))
      const source = readFileSync(join(import.meta.dirname, 'src', 'sw.js'), 'utf8')
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('"__FILES__"', JSON.stringify(files.map((f) => (f === '/index.html' ? '/' : f))))
      writeFileSync(join(outDir, 'sw.js'), source)
    },
  }
}

const api = { target: 'http://127.0.0.1:8787', changeOrigin: false }
export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  build: { outDir: 'dist/client', emptyOutDir: true },
  server: {
    host: 'localhost', port: 5173, strictPort: true,
    proxy: { '/api': api, '/oauth': api, '/mcp': api, '/.well-known': api },
  },
})
