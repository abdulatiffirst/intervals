/** Starts the real server as its own process, in local mode, with its own data folder. Values from .env are never used. */
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, type AddressInfo } from 'node:net'

const NOT_FROM_ENV_FILE = Object.fromEntries(['SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'DATABASE_URL', 'DATABASE_CA_CERT', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET',
  'TOKEN_ENCRYPTION_KEY', 'CRON_SECRET', 'VERCEL', 'NODE_ENV', 'INTERVALS_OPEN', 'INTERVALS_API_PORT'].map((name) => [name, '']))

export async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1')
  await new Promise((r) => probe.once('listening', r))
  const { port } = probe.address() as AddressInfo
  await new Promise((r) => probe.close(r))
  return port
}

/** `url` is where a browser opens it; `address` is the same server without a name lookup. */
export interface LocalServer { url: string; address: string; child: ChildProcess; stop: () => Promise<void>; kill: () => Promise<void>; output: () => string }

/** `cwd` is the folder whose dist/client is served; normally this project. */
export async function startServer(entry: string, data: string, { port, cwd }: { port?: number; cwd?: string } = {}): Promise<LocalServer> {
  port ??= await freePort()
  const url = `http://localhost:${port}`
  const address = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, [entry], {
    cwd,
    env: { ...process.env, ...NOT_FROM_ENV_FILE, PORT: String(port), APP_URL: url, INTERVALS_LOCAL_DATA: data }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let output = ''
  child.stdout!.on('data', (d) => { output += d }); child.stderr!.on('data', (d) => { output += d })
  const gone = new Promise<void>((r) => child.once('exit', () => r()))
  const deadline = Date.now() + 30_000
  for (;;) {
    if (child.exitCode !== null || Date.now() > deadline) { child.kill('SIGKILL'); throw new Error(`The server did not start:\n${output}`) }
    const config = await fetch(`${address}/api/config`).then((r) => r.json() as Promise<{ mode: string }>).catch(() => null)
    if (config && config.mode !== 'local') { child.kill('SIGKILL'); throw new Error('Tests run only against a local database.') }
    if (config) break
    await new Promise((r) => setTimeout(r, 50))
  }
  return {
    url, address, child, output: () => output,
    stop: () => { child.disconnect(); return gone }, // closes the database first
    kill: () => { child.kill('SIGKILL'); return gone },
  }
}

export type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>
export async function localToken({ url, address }: Pick<LocalServer, 'url' | 'address'>): Promise<string> {
  return ((await (await fetch(`${address}/api/local/session`, { method: 'POST', headers: { origin: url } })).json()) as { token: string }).token
}
export async function signIn(server: Pick<LocalServer, 'url' | 'address'>): Promise<Call> {
  const { address } = server
  const token = await localToken(server)
  return async (method, path, body) => {
    const r = await fetch(`${address}/api${path}`, {
      method, headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: r.status, body: await r.json().catch(() => null) }
  }
}
