/** The HTTP application. Runs unchanged on Node.js and on Vercel. */
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { getCookie, setCookie } from 'hono/cookie'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { z } from 'zod'
import type { PublicConfig } from '../../shared/types.ts'
import { categoryInput, grade, reviewSubmit, scheduleUpdate, settingsUpdate, statsRange, tagInput, topicCreate, topicUpdate, uuid } from '../../shared/schemas.ts'
import type { Database } from '../db/database.ts'
import { isLoopback, type Env } from '../env.ts'
import { AppError } from '../errors.ts'
import { safeEqual, sha256 } from '../crypto.ts'
import type { Ctx } from '../services/context.ts'
import * as labels from '../services/labels.ts'
import * as reviews from '../services/reviews.ts'
import { maintain } from '../services/schedule.ts'
import { getSettings, updateSettings } from '../services/settings.ts'
import { getStats } from '../services/stats.ts'
import * as topics from '../services/topics.ts'
import { GoogleError, readIntegration, type GoogleDeps } from '../google/client.ts'
import { createCalendar, disconnect, finishConnect, googleStatus, startConnect, syncLogs } from '../google/connect.ts'
import { syncCalendar, type SyncResult } from '../google/sync.ts'
import * as oauth from '../mcp/oauth.ts'
import { createMcpServer } from '../mcp/server.ts'
import { bearer, ownerId, requireOwner, type VerifyToken } from './auth.ts'
import { rateLimit } from './rate-limit.ts'

export interface AppDeps {
  env: Env
  /** null while the configuration is incomplete. */
  db: Database | null
  verify: VerifyToken | null
  /** Local mode only: the token that signs the browser in on this computer. */
  localToken: string | null
  /** Keeps work running after the response has been sent. */
  background: (work: Promise<unknown>) => void
  fetch?: typeof fetch
  now?: () => Date
}

type Vars = { Variables: { userId: string } }
type C = Context<Vars>

export function createApp(deps: AppDeps) {
  const { env } = deps
  const now = deps.now ?? (() => new Date())
  const app = new Hono<Vars>()

  const db = (): Database => {
    if (!deps.db) throw new AppError(503, 'not_configured', 'Intervals is not configured yet.', { problems: env.problems })
    return deps.db
  }
  const google = (): GoogleDeps => {
    if (!env.google || !env.encryptionKey) throw new AppError(409, 'google_not_configured', 'Google Calendar is not configured on the server.', { missing: env.googleMissing })
    return { db: db(), config: env.google, encryptionKey: env.encryptionKey, appUrl: env.appUrl, now, fetch: deps.fetch ?? fetch }
  }
  const ctxFor = (userId: string): Ctx => ({ db: db(), userId, appUrl: env.appUrl, now })
  const ctx = (c: C) => ctxFor(c.get('userId'))

  async function sync(userId: string): Promise<SyncResult | null> {
    if (!env.google) return null
    if ((await db().asServer(readIntegration)).status !== 'connected') return null
    return syncCalendar(google(), userId)
  }
  /** After a change: bring Google up to date without making the person wait. A failure stays pending and is retried. */
  const syncSoon = (userId: string) => {
    if (env.google) deps.background(sync(userId).catch((e) => console.error('Calendar sync failed:', (e as Error).message)))
  }

  // ---------------------------------------------------------------- common
  app.use('*', async (c, next) => {
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'no-referrer')
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store')
  })
  app.use('*', bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: { code: 'too_large', message: 'The request is too large.' } }, 413) }))
  app.use('*', async (c, next) => {
    // Local mode has no real sign-in, so it answers only to this computer's own address (blocks DNS rebinding).
    if (env.mode === 'local' && !isLoopback(new URL(`http://${c.req.header('host') ?? 'x'}`).hostname)) return c.text('Local mode is available on this computer only.', 403)
    await next()
  })
  app.onError((error, c) => {
    if (error instanceof oauth.OAuthError) {
      if (error.status === 401) c.header('WWW-Authenticate', 'Basic realm="Intervals"')
      return c.json({ error: error.error, error_description: error.message }, error.status as 400)
    }
    if (error instanceof AppError) return c.json({ error: { code: error.code, message: error.message, details: error.details } }, error.status as 400)
    if (error instanceof z.ZodError) {
      return c.json({ error: { code: 'invalid_input', message: error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') } }, 422)
    }
    console.error(`${c.req.method} ${c.req.path} failed:`, error)
    const code = (error as { code?: string }).code
    if (code === '3F000' || code === '42P01') return c.json({ error: { code: 'not_migrated', message: 'The database tables do not exist yet. Run: npm run db:migrate' } }, 503)
    if (error instanceof GoogleError) return c.json({ error: { code: 'google', message: error.message } }, 502)
    // pg reports a connection timeout without a code.
    if (/^(ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|28P01|28000|XX000)/.test(code ?? '') || /timeout exceeded when trying to connect|Connection terminated/.test((error as Error).message)) return c.json({ error: { code: 'database_unavailable', message: 'The database could not be reached. Check DATABASE_URL.' } }, 503)
    return c.json({ error: { code: 'internal', message: 'Something went wrong on the server.' } }, 500)
  })
  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'There is nothing at this address.' } }, 404))

  const body = async <T extends z.ZodType>(c: C, schema: T): Promise<z.output<T>> => {
    const json = await c.req.json().catch(() => { throw new AppError(400, 'invalid_json', 'The request is not valid JSON.') })
    return schema.parse(json)
  }
  const id = (c: C, name = 'id') => uuid.parse(c.req.param(name))
  const clientIp = (c: C) => (c.req.header('x-real-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0] ?? 'local').trim()

  // ---------------------------------------------------------------- public
  app.get('/api/config', (c) => c.json({
    mode: env.mode, supabaseUrl: env.supabase?.url ?? null, supabaseKey: env.supabase?.publishableKey ?? null, problems: env.problems,
  } satisfies PublicConfig))
  app.get('/api/health', async (c) => {
    if (!deps.db) return c.json({ ok: false, database: 'not_configured' }, 503)
    await deps.db.asServer((sql) => sql.query('select 1 from settings'))
    return c.json({ ok: true, database: 'ready' })
  })
  app.post('/api/local/session', (c) => {
    if (env.mode !== 'local' || !deps.localToken) throw new AppError(404, 'not_found', 'Local mode is off.')
    if (c.req.header('origin') !== env.appUrl) throw new AppError(403, 'origin', 'Open Intervals at its own address.')
    return c.json({ token: deps.localToken })
  })

  // ---------------------------------------------------------------- Google: public ends
  app.get('/api/google/callback', async (c) => {
    const back = (result: string) => c.redirect(`${env.appUrl}/integrations?google=${result}`)
    const secret = getCookie(c, 'intervals_google')
    setCookie(c, 'intervals_google', '', { path: '/api/google', maxAge: 0 })
    if (c.req.query('error')) return back('denied')
    const code = c.req.query('code')
    const state = c.req.query('state')
    if (!code || !state || !secret) return back('state')
    try {
      const userId = await finishConnect(google(), { code, state, browserSecret: secret })
      syncSoon(userId)
      return back('connected')
    } catch (error) {
      console.error('Connecting Google Calendar failed:', (error as Error).message)
      return back(error instanceof AppError ? error.code : 'failed')
    }
  })
  app.post('/api/google/webhook', async (c) => {
    const channel = c.req.header('x-goog-channel-id')
    const token = c.req.header('x-goog-channel-token')
    if (!channel || !token || !env.google) return c.body(null, 404)
    const row = await db().asServer(readIntegration)
    if (row.channel_id !== channel || !row.channel_token_hash || !safeEqual(sha256(token), row.channel_token_hash)) return c.body(null, 404)
    const owner = await ownerId(db())
    if (owner && c.req.header('x-goog-resource-state') !== 'sync') syncSoon(owner)
    return c.body(null, 204)
  })

  // ---------------------------------------------------------------- daily job
  app.get('/api/cron', async (c) => {
    if (!env.cronSecret || !safeEqual(bearer(c.req.header('authorization')) ?? '', env.cronSecret)) throw new AppError(401, 'unauthorized', 'Wrong cron secret.')
    const owner = await ownerId(db())
    if (!owner) return c.json({ ok: true, note: 'No owner yet.' })
    const first = await sync(owner) // what was moved in Google counts before anything is treated as missed
    const moved = await maintain(ctxFor(owner))
    const second = moved > 0 ? await sync(owner) : first
    await oauth.cleanUp(db())
    return c.json({ ok: true, moved, calendar: second })
  })

  // ---------------------------------------------------------------- OAuth for assistants
  app.get('/.well-known/oauth-protected-resource', (c) => c.json(oauth.protectedResourceMetadata(env.appUrl)))
  app.get('/.well-known/oauth-protected-resource/mcp', (c) => c.json(oauth.protectedResourceMetadata(env.appUrl)))
  app.get('/.well-known/oauth-authorization-server', (c) => c.json(oauth.authorizationServerMetadata(env.appUrl)))
  app.post('/oauth/register', async (c) => {
    await rateLimit(db(), `register:${clientIp(c)}`, 20, 3600)
    return c.json(await oauth.registerClient(db(), await c.req.json().catch(() => null)), 201)
  })
  const form = async (c: C) => new URLSearchParams(await c.req.text())
  app.post('/oauth/token', async (c) => {
    await rateLimit(db(), `token:${clientIp(c)}`, 120, 60)
    return c.json(await oauth.exchangeToken(db(), env.appUrl, await form(c), c.req.header('authorization')))
  })
  app.post('/oauth/revoke', async (c) => {
    await oauth.revokeToken(db(), await form(c), c.req.header('authorization'))
    return c.body(null, 200)
  })

  // ---------------------------------------------------------------- MCP (Streamable HTTP, stateless)
  app.all('/mcp', async (c) => {
    const token = bearer(c.req.header('authorization'))
    const auth = token ? await oauth.verifyMcpToken(db(), env.appUrl, token) : null
    if (!auth) {
      c.header('WWW-Authenticate', `Bearer ${token ? 'error="invalid_token", ' : ''}resource_metadata="${oauth.resourceMetadataUrl(env.appUrl)}", scope="${oauth.SCOPE}"`)
      return c.json({ error: { code: 'unauthorized', message: 'A valid access token is required.' } }, 401)
    }
    if (c.req.method !== 'POST') {
      c.header('Allow', 'POST')
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'This server is stateless: use POST.' } }, 405)
    }
    const server = createMcpServer(ctxFor(auth.userId), () => syncSoon(auth.userId))
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
    await server.connect(transport)
    return transport.handleRequest(c.req.raw)
  })

  // ---------------------------------------------------------------- private API
  const api = new Hono<Vars>()
  api.use('*', async (c, next) => {
    if (!deps.verify) db() // explains what is missing
    c.set('userId', await requireOwner(db(), deps.verify!, c.req.header('authorization')))
    await next()
  })
  const changed = (c: C) => syncSoon(c.get('userId'))

  api.get('/topics', async (c) => c.json(await topics.listTopics(ctx(c))))
  api.post('/topics', async (c) => { const t = await topics.createTopic(ctx(c), await body(c, topicCreate)); changed(c); return c.json(t, 201) })
  api.get('/topics/:id', async (c) => c.json(await topics.getTopic(ctx(c), id(c))))
  api.patch('/topics/:id', async (c) => { const t = await topics.updateTopic(ctx(c), id(c), await body(c, topicUpdate)); changed(c); return c.json(t) })
  api.delete('/topics/:id', async (c) => { await topics.deleteTopic(ctx(c), id(c)); changed(c); return c.body(null, 204) })
  api.put('/topics/:id/archived', async (c) => {
    const { archived } = await body(c, z.strictObject({ archived: z.boolean() }))
    const t = await topics.setArchived(ctx(c), id(c), archived); changed(c); return c.json(t)
  })
  api.put('/topics/:id/schedule', async (c) => {
    const input = await body(c, scheduleUpdate)
    const t = await topics.rescheduleTopic(ctx(c), id(c), input.nextReviewAt, input.onFull); changed(c); return c.json(t)
  })
  api.get('/topics/:id/preview', async (c) => c.json(await reviews.previewReview(ctx(c), id(c))))
  api.get('/schedule/suggestion', async (c) => c.json({ nextReviewAt: await topics.suggestNextReview(ctx(c)) }))

  api.get('/reviews', async (c) => {
    const q = z.object({ topicId: uuid.optional(), limit: z.coerce.number().int().min(1).max(1000).default(200) }).parse(c.req.query())
    return c.json(await reviews.listReviews(ctx(c), q))
  })
  api.post('/reviews', async (c) => { const r = await reviews.submitReview(ctx(c), await body(c, reviewSubmit)); changed(c); return c.json(r, r.duplicate ? 200 : 201) })
  api.patch('/reviews/:id', async (c) => { const t = await reviews.changeGrade(ctx(c), id(c), (await body(c, z.strictObject({ grade }))).grade); changed(c); return c.json(t) })
  api.delete('/reviews/:id', async (c) => { const t = await reviews.deleteReview(ctx(c), id(c)); changed(c); return c.json(t) })

  api.get('/categories', async (c) => c.json(await labels.listCategories(ctx(c))))
  api.post('/categories', async (c) => c.json(await labels.createCategory(ctx(c), await body(c, categoryInput)), 201))
  api.put('/categories/:id', async (c) => { const r = await labels.updateCategory(ctx(c), id(c), await body(c, categoryInput)); changed(c); return c.json(r) })
  api.delete('/categories/:id', async (c) => { await labels.deleteCategory(ctx(c), id(c)); changed(c); return c.body(null, 204) })
  api.get('/tags', async (c) => c.json(await labels.listTags(ctx(c))))
  api.post('/tags', async (c) => c.json(await labels.createTag(ctx(c), (await body(c, tagInput)).name), 201))
  api.put('/tags/:id', async (c) => c.json(await labels.renameTag(ctx(c), id(c), (await body(c, tagInput)).name)))
  api.delete('/tags/:id', async (c) => { await labels.deleteTag(ctx(c), id(c)); return c.body(null, 204) })

  api.get('/settings', async (c) => c.json(await getSettings(ctx(c))))
  api.patch('/settings', async (c) => { const s = await updateSettings(ctx(c), await body(c, settingsUpdate)); changed(c); return c.json(s) })
  api.get('/stats', async (c) => c.json(await getStats(ctx(c), statsRange.parse(c.req.query('range') ?? '30'))))

  api.get('/google', async (c) => c.json(await googleStatus(db(), env, c.get('userId'), now())))
  api.get('/google/logs', async (c) => c.json(await syncLogs(db(), c.get('userId'))))
  api.post('/google/connect', async (c) => {
    const { url, browserSecret } = await startConnect(google(), c.get('userId'))
    setCookie(c, 'intervals_google', browserSecret, { path: '/api/google', httpOnly: true, sameSite: 'Lax', secure: env.appUrl.startsWith('https:'), maxAge: 600 })
    return c.json({ url })
  })
  api.post('/google/disconnect', async (c) => { await disconnect(google()); return c.body(null, 204) })
  api.post('/google/sync', async (c) => c.json((await sync(c.get('userId'))) ?? { ran: false, pulled: 0, pushed: 0, failed: 0, error: null }))
  api.post('/google/calendar', async (c) => {
    if ((await db().asServer(readIntegration)).status !== 'calendar_missing') throw new AppError(409, 'calendar_exists', 'The current calendar still exists.')
    await createCalendar(google(), c.get('userId'))
    changed(c)
    return c.body(null, 204)
  })

  api.get('/mcp', async (c) => c.json(await oauth.mcpStatus(db(), env.appUrl)))
  api.post('/mcp/tokens', async (c) => {
    const { label } = await body(c, z.strictObject({ label: z.string().trim().min(1).max(100) }))
    return c.json({ token: await oauth.createPersonalToken(db(), env.appUrl, c.get('userId'), label) }, 201)
  })
  api.delete('/mcp/connections/:id', async (c) => { await oauth.revokeConnection(db(), id(c)); return c.body(null, 204) })
  api.post('/mcp/authorize/inspect', async (c) => c.json(await oauth.inspectRequest(db(), env.appUrl, await body(c, oauth.authorizeParams))))
  api.post('/mcp/authorize/decide', async (c) => {
    const { params, approve } = await body(c, z.strictObject({ params: oauth.authorizeParams, approve: z.boolean() }))
    return c.json({ redirect: await oauth.decide(db(), env.appUrl, c.get('userId'), params, approve) })
  })
  app.route('/api', api)
  return app
}
