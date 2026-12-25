import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { OWNER, setup, TOKEN, type Setup } from '../helpers.ts'
import { createApp } from '../../server/http/app.ts'
import { readEnv } from '../../server/env.ts'

let s: Setup
beforeAll(async () => { s = await setup(); await s.call('POST', '/api/topics', { title: 'Private', notes: ['secret'], tags: ['t'] }) })
afterAll(() => s.close())

const as = (role: string, sub: string | null, sql: string) => s.db.raw.transaction(async (tx) => {
  await tx.query(`select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true), set_config('role', $3, true)`, [JSON.stringify({ sub }), sub ?? '', role])
  return (await tx.query(sql)).rows
})

describe('row level security', () => {
  it('is enabled on every table', async () => {
    const { rows } = await s.db.raw.query<any>(`select relname from pg_class where relnamespace = 'intervals'::regnamespace and relkind = 'r' and not relrowsecurity`)
    expect(rows).toEqual([])
  })
  const personal = ['settings', 'categories', 'tags', 'topics', 'topic_tags', 'topic_notes', 'fsrs_states', 'review_schedules', 'review_logs', 'calendar_events', 'sync_logs']
  const secret = ['app_owner', 'google_integration', 'google_oauth_states', 'mcp_clients', 'mcp_auth_codes', 'mcp_grants', 'mcp_tokens', 'rate_limits']
  it('covers every table in one of the two groups', async () => {
    const { rows } = await s.db.raw.query<any>(`select relname from pg_class where relnamespace = 'intervals'::regnamespace and relkind = 'r' order by 1`)
    expect(rows.map((r) => r.relname)).toEqual([...personal, ...secret].sort())
  })
  it('shows the owner their data and another account nothing', async () => {
    expect(await as('authenticated', OWNER, 'select * from intervals.topics')).toHaveLength(1)
    for (const t of personal) expect(await as('authenticated', randomUUID(), `select * from intervals.${t}`)).toEqual([])
    await expect(as('authenticated', randomUUID(), `insert into intervals.tags (name) values ('x')`)).rejects.toThrow(/row-level security/)
    expect(await as('authenticated', randomUUID(), `update intervals.settings set theme = 'light' returning 1`)).toEqual([])
    expect(await as('authenticated', randomUUID(), `delete from intervals.topics returning 1`)).toEqual([])
  })
  it('gives anonymous visitors no access at all', async () => {
    for (const t of [...personal, ...secret]) await expect(as('anon', null, `select * from intervals.${t}`)).rejects.toThrow(/permission denied/)
  })
  it('hides secrets even from the owner’s own session', async () => {
    for (const t of secret) await expect(as('authenticated', OWNER, `select * from intervals.${t}`)).rejects.toThrow(/permission denied/)
  })
  it('refuses a topic without memory or schedule', async () => {
    await expect(s.db.raw.query(`insert into intervals.topics (title, review_duration_minutes) values ('x', 5)`)).rejects.toThrow(/must have a memory state/)
  })
})

describe('HTTP access', () => {
  const routes = ['/api/topics', '/api/reviews', '/api/categories', '/api/tags', '/api/settings', '/api/stats', '/api/google', '/api/google/logs', '/api/mcp', '/api/schedule/suggestion']
  it('requires a valid token on every private route', async () => {
    for (const r of routes) {
      expect((await s.app.request(r, { headers: { host: 'localhost' } })).status).toBe(401)
      expect((await s.app.request(r, { headers: { host: 'localhost', authorization: 'Bearer wrong' } })).status).toBe(401)
      expect((await s.call('GET', r)).status).toBe(200)
    }
  })
  it('refuses a signed-in account that is not the owner', async () => {
    const app = createApp({ env: s.env, db: s.db, verify: async () => randomUUID(), localToken: null, background: () => {} })
    const r = await app.request('/api/topics', { headers: { host: 'localhost', authorization: 'Bearer x' } })
    expect([r.status, ((await r.json()) as any).error.code]).toEqual([403, 'not_owner'])
  })
  it('hands out the local token only to its own page on this computer', async () => {
    const ask = (host: string, origin?: string) => s.app.request('/api/local/session', { method: 'POST', headers: { host, ...(origin ? { origin } : {}) } })
    expect((await ask('localhost:5173', 'http://localhost:5173')).status).toBe(200)
    expect((await ask('localhost:5173', 'https://evil.example')).status).toBe(403)
    expect((await ask('localhost:5173')).status).toBe(403)
    expect((await ask('evil.example', 'http://localhost:5173')).status).toBe(403)
  })
  it('protects the daily job', async () => {
    expect((await s.app.request('/api/cron', { headers: { host: 'localhost' } })).status).toBe(401)
    expect((await s.app.request('/api/cron', { headers: { host: 'localhost', authorization: `Bearer ${TOKEN}` } })).status).toBe(401)
    expect((await s.app.request('/api/cron', { headers: { host: 'localhost', authorization: 'Bearer cron' } })).status).toBe(200)
  })
  it('explains missing configuration instead of crashing, and reveals no values', async () => {
    const env = readEnv({ NODE_ENV: 'production', APP_URL: 'https://a.example', SUPABASE_URL: 'https://x.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_secret_hidden' }, '/h')
    const app = createApp({ env, db: null, verify: null, localToken: null, background: () => {} })
    const config = await (await app.request('/api/config')).text()
    expect(config).toContain('DATABASE_URL is missing')
    expect(config).not.toContain('sb_secret_hidden')
    expect((await app.request('/api/topics')).status).toBe(503)
  })
  it('says so when the database cannot be reached', async () => {
    for (const error of [new Error('timeout exceeded when trying to connect'), Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }), Object.assign(new Error('password'), { code: '28P01' })]) {
      const down = { asUser: () => Promise.reject(error), asServer: () => Promise.reject(error), close: async () => {} }
      const app = createApp({ env: s.env, db: down, verify: async () => OWNER, localToken: null, background: () => {} })
      const r = await app.request('/api/topics', { headers: { host: 'localhost', authorization: 'Bearer x' } })
      expect([r.status, ((await r.json()) as any).error.code]).toEqual([503, 'database_unavailable'])
    }
  })
  it('treats input as data', async () => {
    const title = `'; drop table intervals.topics; -- <script>alert(1)</script>`
    expect((await s.call('POST', '/api/topics', { title })).body.title).toBe(title)
    expect((await s.call('GET', `/api/topics/not-a-uuid`)).status).toBe(422)
  })
})
