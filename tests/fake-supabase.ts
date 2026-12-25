/** Stands in for a Supabase project in tests: sign-in service over HTTP, and Postgres over the network. Nothing here talks to supabase.com. */
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { openPglite, type LocalDatabase } from '../server/db/pglite.ts'
import { freePort } from './local-server.ts'

interface Account { id: string; email: string; password: string }
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')

export async function fakeSupabase() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const port = await freePort()
  const url = `http://localhost:${port}`
  const accounts: Account[] = []
  const refresh = new Map<string, Account>()
  const recovery = new Map<string, { account: Account; challenge: string }>()
  const user = (a: Account) => ({ id: a.id, aud: 'authenticated', role: 'authenticated', email: a.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() })
  const token = (a: Account, extra: object = {}) => {
    const now = Math.floor(Date.now() / 1000)
    const text = `${b64({ alg: 'ES256', typ: 'JWT', kid: 'k1' })}.${b64({ iss: `${url}/auth/v1`, sub: a.id, aud: 'authenticated', role: 'authenticated', email: a.email, iat: now, exp: now + 3600, session_id: randomUUID(), is_anonymous: false, ...extra })}`
    return `${text}.${sign('sha256', Buffer.from(text), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
  }
  const session = (a: Account) => {
    const r = randomUUID()
    refresh.set(r, a)
    return { access_token: token(a), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: r, user: user(a) }
  }
  const bySub = (req: IncomingMessage) => accounts.find((a) => a.id === JSON.parse(Buffer.from((req.headers.authorization ?? '').split('.')[1] ?? 'e30', 'base64url').toString()).sub)
  const answer = (req: IncomingMessage, body: any): [number, unknown] => {
    const { pathname, searchParams } = new URL(req.url!, url)
    const grant = searchParams.get('grant_type')
    switch (`${req.method} ${pathname}`) {
      case 'GET /auth/v1/.well-known/jwks.json': return [200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256', use: 'sig', key_ops: ['verify'] }] }]
      case 'POST /auth/v1/token': {
        if (grant === 'password') {
          const a = accounts.find((x) => x.email === body.email && x.password === body.password)
          return a ? [200, session(a)] : [400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }]
        }
        if (grant === 'refresh_token') { const a = refresh.get(body.refresh_token); return a ? [200, session(a)] : [400, { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }] }
        const found = recovery.get(body.auth_code)
        if (!found || createHash('sha256').update(body.code_verifier).digest('base64url') !== found.challenge) return [400, { error_code: 'bad_code_verifier', msg: 'code verifier does not match' }]
        recovery.delete(body.auth_code)
        return [200, session(found.account)]
      }
      case 'POST /auth/v1/recover': { const account = accounts.find((x) => x.email === body.email); if (account) recovery.set(randomUUID(), { account, challenge: body.code_challenge }); return [200, {}] }
      case 'GET /auth/v1/user': { const a = bySub(req); return a ? [200, user(a)] : [401, {}] }
      case 'PUT /auth/v1/user': { const a = bySub(req)!; if (a.password === body.password) return [422, { error_code: 'same_password', msg: 'New password should be different' }]; a.password = body.password; return [200, user(a)] }
      case 'POST /auth/v1/logout': return [204, null]
      default: return [404, { msg: `${req.method} ${pathname}` }]
    }
  }
  const http = createServer((req, res) => {
    let text = ''
    req.on('data', (d) => { text += d }).on('end', () => {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, apikey, content-type, x-client-info, x-supabase-api-version', 'access-control-allow-methods': '*, PUT, POST, GET' }
      if (req.method === 'OPTIONS') return res.writeHead(204, cors).end()
      const [status, body] = answer(req, text ? JSON.parse(text) : {})
      res.writeHead(status, { ...cors, 'content-type': 'application/json' }).end(body === null ? undefined : JSON.stringify(body))
    })
  }).listen(port, 'localhost')

  const db: LocalDatabase = await openPglite(undefined, []) // no tables of ours yet: the migration script has to create them
  const dbPort = await freePort()
  const socket = new PGLiteSocketServer({ db: db.raw, port: dbPort, host: '127.0.0.1', maxConnections: 20 })
  await socket.start()
  return {
    url, databaseUrl: `postgresql://postgres:postgres@127.0.0.1:${dbPort}/postgres`, db: db.raw, token,
    async addAccount(email: string, password: string) { const a = { id: randomUUID(), email, password }; accounts.push(a); await db.raw.query('insert into auth.users (id, email) values ($1, $2)', [a.id, email]); return a },
    /** The code in the last password reset mail. */
    resetCode: () => [...recovery.keys()].at(-1)!,
    async stop() { http.closeAllConnections(); http.close(); await socket.stop(); await db.close() },
  }
}
