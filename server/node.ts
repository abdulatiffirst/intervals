/** Node.js entry: the API, and the built pages when they exist. Also runs the periodic check. */
import { spawn } from 'node:child_process'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import { Readable } from 'node:stream'
import { serve } from '@hono/node-server'
import { isLoopback } from './env.ts'
import { ALREADY_RUNNING, AlreadyRunning } from './lock.ts'
import { randomToken } from './crypto.ts'
import { pageHeaders } from './security-headers.ts'
import { buildApp } from './start.ts'

if (existsSync('.env')) process.loadEnvFile('.env')
const root = process.cwd()
const apiOnly = process.env.INTERVALS_API_PORT?.trim()
/** start.bat asks for the browser to open once the server answers. */
const openBrowser = (address: string) => {
  if (process.env.INTERVALS_OPEN && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', address], { stdio: 'ignore' })
}
const { app, env } = await buildApp((work) => { void work }, join(root, 'supabase', 'migrations')).catch((error: unknown) => {
  if (!(error instanceof AlreadyRunning)) throw error
  console.error(`\n  ${error.message}`)
  openBrowser(process.env.APP_URL?.trim() || 'http://localhost:5173')
  process.exit(ALREADY_RUNNING)
})
env.cronSecret ??= randomToken()

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
}
const client = join(root, 'dist', 'client')
const headers = pageHeaders(env.supabase?.url ?? null)
const isApi = (path: string) => /^\/(api|oauth|mcp|\.well-known)(\/|$)/.test(path)

function page(path: string): Response {
  let file: string
  try { file = normalize(join(client, decodeURIComponent(path))) } catch { return new Response('Bad address', { status: 400 }) }
  if (!file.startsWith(client + sep) || !existsSync(file) || !statSync(file).isFile()) {
    if (extname(path)) return new Response('Not found', { status: 404 })
    file = join(client, 'index.html')
    if (!existsSync(file)) return new Response('Run "npm run build" first, or use "npm run dev".', { status: 503 })
  }
  return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    headers: {
      ...headers, 'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    },
  })
}

const url = new URL(env.appUrl)
const local = isLoopback(url.hostname)
const port = Number(apiOnly || process.env.PORT?.trim() || (local ? url.port || 80 : 3000))
const server = serve({
  port,
  hostname: local || apiOnly ? '127.0.0.1' : '0.0.0.0',
  fetch: (request) => {
    const { pathname } = new URL(request.url)
    return apiOnly || isApi(pathname) ? app.fetch(request) : page(pathname)
  },
}, () => {
  if (!apiOnly) console.log(`\n  Intervals is running at ${env.appUrl}`)
  console.log(`  Mode: ${env.mode === 'local' ? `local (data in ${env.localDataDir})` : 'Supabase'}`)
  for (const problem of env.problems) console.warn(`  Configuration: ${problem}`)
  openBrowser(env.appUrl)
})
server.on('error', (error: NodeJS.ErrnoException) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is already in use. Close the other program (or another Intervals window) and try again.` : error)
  process.exit(1)
})

/** Moves missed reviews and checks Google every five minutes while this process runs. */
const tick = async () => {
  if (env.problems.length > 0) return
  const response = await app.request('/api/cron', { headers: { authorization: `Bearer ${env.cronSecret}`, host: 'localhost' } })
  if (!response.ok) console.error('Periodic check failed:', (await response.text()).slice(0, 300))
}
setTimeout(() => void tick(), 3_000).unref()
setInterval(() => void tick(), 5 * 60_000).unref()
