import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { MAX_UNUSED_CLIENTS, registerClient } from '../../server/mcp/oauth.ts'
import { setup, TOKEN, type Setup } from '../helpers.ts'

/** Real HTTP and the official MCP client, including its own OAuth implementation. */
let s: Setup
let base: string
let server: ReturnType<typeof serve>
beforeAll(async () => {
  // The address is part of OAuth, so find a free port first and then build the app for it.
  const probe = serve({ fetch: () => new Response(), port: 0, hostname: '127.0.0.1' })
  await new Promise((r) => probe.once('listening', r))
  const { port } = probe.address() as AddressInfo
  await new Promise((r) => probe.close(r))
  base = `http://localhost:${port}`
  s = await setup({ appUrl: base })
  server = serve({ fetch: s.app.fetch, port, hostname: 'localhost', serverOptions: { keepAliveTimeout: 60_000 } })
  await new Promise((r) => server.once('listening', r))
})
afterAll(async () => { server.close(); await s.close() })

const redirect = 'http://localhost:9999/callback'
function provider() {
  const saved: any = {}
  const p: OAuthClientProvider = {
    redirectUrl: redirect,
    clientMetadata: { client_name: 'Test assistant', redirect_uris: [redirect], token_endpoint_auth_method: 'none' },
    clientInformation: () => saved.client, saveClientInformation: (c) => { saved.client = c },
    tokens: () => saved.tokens, saveTokens: (t) => { saved.tokens = t },
    redirectToAuthorization: (url) => { saved.url = url }, saveCodeVerifier: (v) => { saved.verifier = v }, codeVerifier: () => saved.verifier,
  }
  return { p, saved }
}
const approve = async (url: URL, yes = true) => {
  const params = Object.fromEntries(url.searchParams)
  const seen = await s.call('POST', '/api/mcp/authorize/inspect', params)
  const done = await s.call('POST', '/api/mcp/authorize/decide', { params, approve: yes })
  return { seen: seen.body, to: new URL(done.body.redirect) }
}
async function connect() {
  const { p, saved } = provider()
  const first = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: p })
  await expect(new Client({ name: 't', version: '1' }).connect(first)).rejects.toThrow(/unauthorized/i)
  const { seen, to } = await approve(saved.url)
  await first.finishAuth(to.searchParams.get('code')!)
  const client = new Client({ name: 't', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: p }))
  const tool = async (name: string, args: object = {}) => {
    const r: any = await client.callTool({ name, arguments: args as Record<string, unknown> })
    let value: any = r.content[0].text
    try { value = JSON.parse(value) } catch { /* protocol-level validation message */ }
    return { error: Boolean(r.isError), value }
  }
  return { client, saved, seen, to, tool }
}
const post = (path: string, body: Record<string, string>) => fetch(base + path, { method: 'POST', body: new URLSearchParams(body) })

describe('authorization', () => {
  it('publishes the metadata clients look for', async () => {
    const r = await fetch(`${base}/mcp`, { method: 'POST' })
    expect(r.status).toBe(401)
    const url = /resource_metadata="([^"]+)"/.exec(r.headers.get('www-authenticate')!)![1]!
    const resource = await (await fetch(url)).json()
    expect(resource).toMatchObject({ resource: `${base}/mcp`, authorization_servers: [base] })
    expect(await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()).toMatchObject({
      issuer: base, code_challenge_methods_supported: ['S256'], authorization_response_iss_parameter_supported: true, registration_endpoint: `${base}/oauth/register`,
    })
  })
  it('connects the official client through registration, PKCE and consent', async () => {
    const { client, seen, to, saved } = await connect()
    expect(seen).toEqual({ clientName: 'Test assistant', redirectHost: 'localhost:9999', error: null })
    expect(to.searchParams.get('iss')).toBe(base)
    expect(client.getServerVersion()?.name).toBe('intervals')
    expect(saved.tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600 })
    const stored = JSON.stringify((await s.db.raw.query('select * from intervals.mcp_tokens')).rows)
    expect(stored).not.toContain(saved.tokens.access_token)
  })
  it('keeps a limited number of registrations, but never drops a connected one', async () => {
    const { client, saved } = await connect()
    const kept = async () => (await s.db.raw.query<any>('select client_id from intervals.mcp_clients')).rows.map((r) => r.client_id as string)
    let last = ''
    for (let i = 0; i < MAX_UNUSED_CLIENTS + 5; i++) last = (await registerClient(s.db, { redirect_uris: [redirect] })).client_id
    const ids = await kept()
    expect(ids).toContain(saved.client.client_id)
    expect(ids).toContain(last)
    const unused = (await s.db.raw.query<any>('select count(*)::int as n from intervals.mcp_clients c where not exists (select 1 from intervals.mcp_grants g where g.client_id = c.client_id)')).rows[0].n
    expect(unused).toBe(MAX_UNUSED_CLIENTS)
    expect((await client.listTools()).tools.length).toBeGreaterThan(20)
  })
  it('sends a refusal back to the client', async () => {
    const { p, saved } = provider()
    await expect(new Client({ name: 't', version: '1' }).connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: p }))).rejects.toThrow()
    const { to } = await approve(saved.url, false)
    expect(Object.fromEntries(to.searchParams)).toMatchObject({ error: 'access_denied', iss: base })
  })
  it('never redirects to an address that was not registered', async () => {
    const { p, saved } = provider()
    await expect(new Client({ name: 't', version: '1' }).connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: p }))).rejects.toThrow()
    saved.url.searchParams.set('redirect_uri', 'https://evil.example/')
    const r = await s.call('POST', '/api/mcp/authorize/decide', { params: Object.fromEntries(saved.url.searchParams), approve: true })
    expect(r).toMatchObject({ status: 400, body: { error: { code: 'bad_redirect' } } })
    for (const uri of ['http://evil.example/', 'javascript:alert(1)', 'https://a.example/#x']) {
      expect((await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [uri] }) })).status).toBe(400)
    }
  })
  it('requires PKCE, a matching verifier, and accepts a code once', async () => {
    const { client_id } = await (await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'c', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }) })).json() as any
    const verifier = randomBytes(32).toString('base64url')
    const params = { response_type: 'code', client_id, redirect_uri: redirect, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' }
    const code = async (p: object = params) => new URL((await s.call('POST', '/api/mcp/authorize/decide', { params: p, approve: true })).body.redirect).searchParams
    expect((await code({ ...params, code_challenge: undefined })).get('error')).toBe('invalid_request')
    expect((await code({ ...params, code_challenge_method: 'plain' })).get('error')).toBe('invalid_request')
    expect((await code({ ...params, resource: 'https://other.example/mcp' })).get('error')).toBe('invalid_target')
    const redeem = async (c: string, v = verifier) => post('/oauth/token', { grant_type: 'authorization_code', client_id, redirect_uri: redirect, code: c, code_verifier: v })
    expect((await redeem((await code()).get('code')!, 'wrong')).status).toBe(400)
    const good = (await code()).get('code')!
    const tokens = await (await redeem(good)).json() as any
    const ping = (t: string) => fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' }).then((r) => r.status)
    expect(await ping(tokens.access_token)).toBe(200)
    expect(await (await redeem(good)).json()).toMatchObject({ error: 'invalid_grant' })
    expect(await ping(tokens.access_token)).toBe(401) // a replayed code closes the whole connection
  })
  it('rotates refresh tokens, and closes the connection when an old one is replayed', async () => {
    const { saved } = await connect()
    const refresh = (t: string) => post('/oauth/token', { grant_type: 'refresh_token', client_id: saved.client.client_id, refresh_token: t })
    const next = await (await refresh(saved.tokens.refresh_token)).json() as any
    expect(next.refresh_token).not.toBe(saved.tokens.refresh_token)
    await s.db.raw.exec(`update intervals.mcp_tokens set used_at = now() - interval '5 minutes' where used_at is not null`)
    expect((await refresh(saved.tokens.refresh_token)).status).toBe(400)
    expect((await refresh(next.refresh_token)).status).toBe(400)
  })
  it('rejects other tokens, expired tokens and revoked connections', async () => {
    const { client, saved } = await connect()
    const status = (t: string) => fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${t}` } }).then((r) => r.status)
    expect(await status(TOKEN)).toBe(401) // the web session is not an MCP token
    expect(await status(saved.tokens.refresh_token)).toBe(401)
    expect((await s.app.request('/api/topics', { headers: { host: 'localhost', authorization: `Bearer ${saved.tokens.access_token}` } })).status).toBe(401)
    const { connections } = (await s.call('GET', '/api/mcp')).body
    expect(connections[0]).toMatchObject({ label: 'Test assistant', kind: 'oauth' })
    for (const c of connections) await s.call('DELETE', `/api/mcp/connections/${c.id}`)
    await expect(client.listTools()).rejects.toThrow()
  })
  it('supports personal tokens, which can be revoked', async () => {
    const { token } = (await s.call('POST', '/api/mcp/tokens', { label: 'Gemini' })).body
    const open = () => { const c = new Client({ name: 't', version: '1' }); return c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } })).then(() => c) }
    expect((await (await open()).listTools()).tools.length).toBeGreaterThan(20)
    const mine = (await s.call('GET', '/api/mcp')).body.connections.find((c: any) => c.label === 'Gemini')
    await s.call('DELETE', `/api/mcp/connections/${mine.id}`)
    await expect(open()).rejects.toThrow()
  })
})

describe('tools', () => {
  let c: Awaited<ReturnType<typeof connect>>
  beforeAll(async () => { c = await connect() })

  it('are discoverable, described, and marked as reading or writing', async () => {
    const { tools } = await c.client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'archive_topic', 'correct_review', 'create_category', 'create_tag', 'create_topic', 'delete_category', 'delete_review', 'delete_tag', 'delete_topic',
      'get_memory_state', 'get_review_history', 'get_schedule', 'get_settings', 'get_statistics', 'get_topic', 'list_categories', 'list_tags', 'list_topics',
      'record_review', 'rename_tag', 'search_topics', 'update_category', 'update_next_review', 'update_settings', 'update_topic'])
    for (const t of tools) {
      expect(t.description).toBeTruthy()
      expect(t.inputSchema.type).toBe('object')
      expect(t.annotations?.readOnlyHint).toBe(/^(get|list|search)_/.test(t.name))
    }
  })
  it('manage categories, tags and topics in the same database as the app', async () => {
    const cat = (await c.tool('create_category', { name: 'Maths', color: '#aa00ff' })).value
    const t = (await c.tool('create_topic', { title: 'Eigenvalues', category_id: cat.id, tags: ['algebra'], notes: ['Av = λv', 'det(A − λI) = 0'] })).value
    expect((await s.call('GET', `/api/topics/${t.id}`)).body).toMatchObject({ title: 'Eigenvalues', category: { name: 'Maths' }, reviewDurationMinutes: 20 })
    expect((await c.tool('search_topics', { query: 'λv algebra' })).value.topics[0].id).toBe(t.id)
    const edited = (await c.tool('update_topic', { topic_id: t.id, notes: ['only'], importance: 5 })).value
    expect(edited).toMatchObject({ importance: 5, notes: [{ content: 'only' }], tags: [{ name: 'algebra' }] })
    expect((await c.tool('rename_tag', { tag_id: t.tags[0].id, name: 'linear' })).value.name).toBe('linear')
    await c.tool('delete_tag', { tag_id: t.tags[0].id })
    await c.tool('update_category', { category_id: cat.id, name: 'Math' })
    expect((await c.tool('list_categories')).value[0]).toMatchObject({ name: 'Math', topicCount: 1 })
    await c.tool('delete_category', { category_id: cat.id })
    expect((await c.tool('get_topic', { topic_id: t.id })).value).toMatchObject({ category: null, tags: [] })
    await c.tool('delete_topic', { topic_id: t.id })
    expect((await c.tool('get_topic', { topic_id: t.id })).value.error).toBe('not_found')
  })
  it('record reviews with the four grades only, and never twice', async () => {
    const t = (await c.tool('create_topic', { title: 'R' })).value
    for (const grade of ['5', 'perfect', 3]) expect((await c.tool('record_review', { topic_id: t.id, grade })).error).toBe(true)
    const op = randomUUID()
    const planned = (await c.tool('get_memory_state', { topic_id: t.id })).value.intervalDaysByGrade
    const r = (await c.tool('record_review', { topic_id: t.id, grade: 'good', operation_id: op })).value
    expect(r).toMatchObject({ duplicate: false, memory: { reps: 1 } })
    expect((Date.parse(r.nextReviewAt.slice(0, 10)) - Date.parse('2026-03-02')) / 86_400_000).toBe(planned.good)
    expect((await c.tool('record_review', { topic_id: t.id, grade: 'good', operation_id: op })).value.duplicate).toBe(true)
    expect((await c.tool('record_review', { topic_id: t.id, grade: 'good' })).value.error).toBe('just_reviewed')
    const [log] = (await c.tool('get_review_history', { topic_id: t.id })).value
    expect(log).toMatchObject({ grade: 3, source: 'mcp' })
    expect((await c.tool('correct_review', { review_id: log.id, grade: 'easy' })).value.memory.stability).toBeGreaterThan(r.memory.stability)
    expect((await c.tool('delete_review', { review_id: log.id })).value.memory.reps).toBe(0)
  })
  it('move dates without touching memory, under the same daily maximum', async () => {
    await c.tool('update_settings', { maxReviewsPerDay: 1 })
    await c.tool('create_topic', { title: 'S1', next_review_at: '2026-04-01T10:00:00Z' })
    const t = (await c.tool('create_topic', { title: 'S2' })).value
    const full = await c.tool('update_next_review', { topic_id: t.id, next_review_at: '2026-04-01T12:00:00Z' })
    expect(full).toMatchObject({ error: true, value: { error: 'day_full', details: { suggestion: '2026-04-02T12:00:00.000Z' } } })
    expect((await c.tool('update_next_review', { topic_id: t.id, next_review_at: '2026-04-01T12:00:00Z', when_full: 'next' })).value.nextReviewAt).toBe('2026-04-02T12:00:00.000Z')
    expect((await c.tool('get_topic', { topic_id: t.id })).value.memory).toMatchObject({ reps: 0 })
    expect(Object.keys((await c.tool('get_schedule', { from: '2026-04-01' })).value.days)).toEqual(['2026-04-01', '2026-04-02'])
  })
  it('read statistics and settings, and expose no secret', async () => {
    expect((await c.tool('get_statistics', { range: 'all' })).value).toHaveProperty('observedRetention')
    const settings = JSON.stringify((await c.tool('get_settings')).value)
    expect(settings).not.toMatch(/token|secret|password|key/i)
    expect((await c.tool('update_settings', { supabaseUrl: 'x' })).error).toBe(true)
  })
})
