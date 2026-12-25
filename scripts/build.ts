/**
 * Production build:
 *   dist/client       the pages
 *   dist/server       the Node.js server (uses node_modules)
 *   .vercel/output    the same app for Vercel (Build Output API, self-contained)
 */
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { build as bundle, type BuildOptions } from 'esbuild'
import { build as buildClient } from 'vite'
import { pageHeaders } from '../server/security-headers.ts'

await buildClient({ logLevel: 'warn' })

const common: BuildOptions = { bundle: true, platform: 'node', target: 'node24', format: 'esm', sourcemap: 'linked', logLevel: 'warning' }
await bundle({ ...common, entryPoints: ['server/node.ts'], outfile: 'dist/server/node.mjs', packages: 'external' })

const out = '.vercel/output'
rmSync(out, { recursive: true, force: true })
const fn = `${out}/functions/api.func`
mkdirSync(fn, { recursive: true })
await bundle({
  ...common, entryPoints: ['server/vercel.ts'], outfile: `${fn}/index.mjs`, sourcemap: false, minifySyntax: true,
  // The embedded database is for local mode only; pg-native is an optional extra of pg.
  external: ['@electric-sql/pglite', 'pg-native'],
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
})
writeFileSync(`${fn}/package.json`, '{"type":"module"}\n')
writeFileSync(`${fn}/.vc-config.json`, JSON.stringify({ runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false, maxDuration: 60 }, null, 2))
cpSync('dist/client', `${out}/static`, { recursive: true })
writeFileSync(`${out}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: '^/(?:api|oauth|mcp|\\.well-known)(?:/.*)?$', dest: '/api' },
    { src: '/.*', headers: pageHeaders(process.env.SUPABASE_URL?.replace(/\/+$/, '') || null), continue: true },
    { src: '/assets/.*', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '/sw\\.js', headers: { 'Cache-Control': 'no-cache' }, continue: true },
    { handle: 'filesystem' },
    { src: '/[^.]*', dest: '/index.html' },
  ],
  crons: [{ path: '/api/cron', schedule: '0 3 * * *' }],
}, null, 2))
console.log('Built: dist/ (Node.js server) and .vercel/output (Vercel).')
