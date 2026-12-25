/**
 * A small OAuth 2.1 authorization server for assistants: authorization code
 * with mandatory PKCE (S256), dynamic client registration, rotating refresh
 * tokens and revocation. Only hashes of secrets are stored.
 */
import { z } from 'zod'
import type { Database, Sql } from '../db/database.ts'
import { isLoopback } from '../env.ts'
import { randomToken, safeEqual, sha256 } from '../crypto.ts'
import { AppError, notFound } from '../errors.ts'
import type { McpStatus } from '../../shared/types.ts'

export const SCOPE = 'intervals'
const ACCESS_SECONDS = 3600
const REFRESH_SECONDS = 90 * 86_400
/** Anyone may register a client, so only this many without an approved connection are kept. */
export const MAX_UNUSED_CLIENTS = 200
/** A client whose network dropped the answer may repeat a refresh for this long. */
const REUSE_GRACE_SECONDS = 30

export const mcpResource = (appUrl: string) => `${appUrl}/mcp`
export const resourceMetadataUrl = (appUrl: string) => `${appUrl}/.well-known/oauth-protected-resource/mcp`

export const protectedResourceMetadata = (appUrl: string) => ({
  resource: mcpResource(appUrl),
  authorization_servers: [appUrl],
  scopes_supported: [SCOPE, 'offline_access'],
  bearer_methods_supported: ['header'],
  resource_name: 'Intervals',
})

export const authorizationServerMetadata = (appUrl: string) => ({
  issuer: appUrl,
  authorization_endpoint: `${appUrl}/authorize`,
  token_endpoint: `${appUrl}/oauth/token`,
  registration_endpoint: `${appUrl}/oauth/register`,
  revocation_endpoint: `${appUrl}/oauth/revoke`,
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
  scopes_supported: [SCOPE, 'offline_access'],
  authorization_response_iss_parameter_supported: true,
})

export class OAuthError extends Error {
  readonly status: number
  readonly error: string
  constructor(error: string, description: string, status = 400) {
    super(description)
    this.error = error
    this.status = status
  }
}

// ------------------------------------------------------------------ clients

function acceptableRedirect(uri: string): boolean {
  let url: URL
  try { url = new URL(uri) } catch { return false }
  if (url.hash || url.username || url.password) return false
  return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopback(url.hostname))
}

const registration = z.object({
  client_name: z.string().trim().min(1).max(200).optional(),
  redirect_uris: z.array(z.string().max(2000).refine(acceptableRedirect)).min(1).max(10),
  token_endpoint_auth_method: z.enum(['none', 'client_secret_post', 'client_secret_basic']).default('client_secret_basic'),
})

export async function registerClient(db: Database, body: unknown) {
  const parsed = registration.safeParse(body)
  if (!parsed.success) {
    const redirect = parsed.error.issues.some((i) => i.path[0] === 'redirect_uris')
    throw new OAuthError(redirect ? 'invalid_redirect_uri' : 'invalid_client_metadata',
      redirect ? 'redirect_uris must be https addresses, or http on localhost.' : 'The client metadata is not valid.')
  }
  const { client_name: name = 'Unnamed assistant', redirect_uris: uris, token_endpoint_auth_method: method } = parsed.data
  const clientId = `iv_client_${randomToken(16)}`
  const secret = method === 'none' ? null : randomToken()
  await db.asServer(async (sql) => {
    await sql.query('insert into mcp_clients (client_id, client_name, redirect_uris, secret_hash) values ($1, $2, $3::jsonb, $4)',
      [clientId, name, JSON.stringify(uris), secret && sha256(secret)])
    await sql.query(`delete from mcp_clients where client_id in (
      select c.client_id from mcp_clients c where not exists (select 1 from mcp_grants g where g.client_id = c.client_id)
      order by c.created_at desc, c.client_id = $1 desc offset $2)`, [clientId, MAX_UNUSED_CLIENTS])
  })
  return {
    client_id: clientId, client_name: name, redirect_uris: uris, token_endpoint_auth_method: method,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: `${SCOPE} offline_access`,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
  }
}

/** Exact match, except that a loopback address may use any port (RFC 8252, section 7.3). */
export function redirectAllowed(registered: readonly string[], requested: string): boolean {
  if (registered.includes(requested)) return true
  if (!acceptableRedirect(requested)) return false
  const want = new URL(requested)
  if (!isLoopback(want.hostname)) return false
  want.port = ''
  return registered.some((uri) => { const u = new URL(uri); u.port = ''; return u.href === want.href })
}

// ------------------------------------------------------------------ authorization

export const authorizeParams = z.object({
  response_type: z.string().optional(),
  client_id: z.string().max(200),
  redirect_uri: z.string().max(2000),
  code_challenge: z.string().max(200).optional(),
  code_challenge_method: z.string().optional(),
  state: z.string().max(4000).optional(),
  scope: z.string().max(500).optional(),
  resource: z.string().max(2000).optional(),
})
export type AuthorizeParams = z.infer<typeof authorizeParams>

function redirectWith(appUrl: string, p: AuthorizeParams, extra: Record<string, string>): string {
  const url = new URL(p.redirect_uri)
  for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v)
  if (p.state !== undefined) url.searchParams.set('state', p.state)
  url.searchParams.set('iss', appUrl) // RFC 9207
  return url.toString()
}

/**
 * Check a request before showing the consent screen. An unknown client or
 * redirect address is an error on our own page: nothing is ever sent to it.
 */
export async function inspectRequest(db: Database, appUrl: string, p: AuthorizeParams): Promise<{ clientName: string; redirectHost: string; error: string | null }> {
  const [client] = await db.asServer((sql) => sql.query<{ client_name: string; redirect_uris: string[] }>(
    'select client_name, redirect_uris from mcp_clients where client_id = $1', [p.client_id]))
  if (!client) throw new AppError(400, 'unknown_client', 'This assistant is not registered. Remove the connection in the assistant and add it again.')
  if (!redirectAllowed(client.redirect_uris, p.redirect_uri)) throw new AppError(400, 'bad_redirect', 'The return address does not match the one this assistant registered.')
  let error: string | null = null
  if (p.response_type !== 'code') error = 'unsupported_response_type'
  else if (!/^[\w-]{43}$/.test(p.code_challenge ?? '') || p.code_challenge_method !== 'S256') error = 'invalid_request'
  else if (p.resource !== undefined && ![mcpResource(appUrl), appUrl, `${appUrl}/`].includes(p.resource)) error = 'invalid_target'
  else if (p.scope && !p.scope.split(' ').every((s) => [SCOPE, 'offline_access', ''].includes(s))) error = 'invalid_scope'
  return { clientName: client.client_name, redirectHost: new URL(p.redirect_uri).host, error }
}

export async function decide(db: Database, appUrl: string, userId: string, p: AuthorizeParams, approve: boolean): Promise<string> {
  const { clientName, error } = await inspectRequest(db, appUrl, p)
  if (error) return redirectWith(appUrl, p, { error })
  if (!approve) return redirectWith(appUrl, p, { error: 'access_denied' })
  const code = randomToken()
  await db.asServer(async (sql) => {
    const [grant] = await sql.query<{ id: string }>(
      `insert into mcp_grants (kind, client_id, label, user_id, resource, scope) values ('oauth', $1, $2, $3::uuid, $4, $5) returning id`,
      [p.client_id, clientName, userId, mcpResource(appUrl), SCOPE])
    await sql.query(
      `insert into mcp_auth_codes (code_hash, grant_id, client_id, user_id, redirect_uri, code_challenge, resource, scope, expires_at)
       values ($1, $2::uuid, $3, $4::uuid, $5, $6, $7, $8, now() + interval '5 minutes')`,
      [sha256(code), grant!.id, p.client_id, userId, p.redirect_uri, p.code_challenge, mcpResource(appUrl), SCOPE])
  })
  return redirectWith(appUrl, p, { code })
}

// ------------------------------------------------------------------ tokens

async function issue(sql: Sql, grantId: string) {
  const access = `iv_at_${randomToken()}`
  const refresh = `iv_rt_${randomToken()}`
  await sql.query(
    `insert into mcp_tokens (token_hash, grant_id, kind, expires_at) values
       ($1, $3::uuid, 'access', now() + make_interval(secs => $4)), ($2, $3::uuid, 'refresh', now() + make_interval(secs => $5))`,
    [sha256(access), sha256(refresh), grantId, ACCESS_SECONDS, REFRESH_SECONDS])
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: `${SCOPE} offline_access` }
}

async function authenticateClient(sql: Sql, form: URLSearchParams, authorization: string | undefined): Promise<string> {
  let id = form.get('client_id')
  let secret = form.get('client_secret')
  const basic = /^Basic (.+)$/i.exec(authorization ?? '')?.[1]
  if (basic) {
    try {
      const [u, p] = Buffer.from(basic, 'base64').toString().split(':')
      id = decodeURIComponent(u ?? '')
      secret = decodeURIComponent(p ?? '')
    } catch { throw new OAuthError('invalid_client', 'The client credentials are malformed.', 401) }
  }
  const [client] = id ? await sql.query<{ secret_hash: string | null }>('select secret_hash from mcp_clients where client_id = $1', [id]) : []
  if (!client || (client.secret_hash && !(secret && safeEqual(sha256(secret), client.secret_hash)))) {
    throw new OAuthError('invalid_client', 'Unknown client or wrong client secret.', 401)
  }
  await sql.query('update mcp_clients set last_used_at = now() where client_id = $1', [id])
  return id!
}

const revokeGrant = (sql: Sql, id: string) => sql.query('update mcp_grants set revoked_at = coalesce(revoked_at, now()) where id = $1::uuid', [id])

export async function exchangeToken(db: Database, appUrl: string, form: URLSearchParams, authorization: string | undefined) {
  // Errors that must also revoke something are returned, not thrown, so the revocation is committed.
  const result = await db.asServer(async (sql) => {
    const clientId = await authenticateClient(sql, form, authorization)
    const resource = form.get('resource')
    if (resource && ![mcpResource(appUrl), appUrl, `${appUrl}/`].includes(resource)) throw new OAuthError('invalid_target', 'Unknown resource.')

    if (form.get('grant_type') === 'authorization_code') {
      const [code] = await sql.query<{ grant_id: string; client_id: string; redirect_uri: string; code_challenge: string; used_at: Date | null; expired: boolean; revoked: boolean }>(
        `select c.*, c.expires_at < now() as expired, g.revoked_at is not null as revoked
         from mcp_auth_codes c join mcp_grants g on g.id = c.grant_id where code_hash = $1 for update of c`, [sha256(form.get('code') ?? '')])
      if (!code || code.client_id !== clientId) return new OAuthError('invalid_grant', 'The authorization code is not valid.')
      if (code.used_at) { await revokeGrant(sql, code.grant_id); return new OAuthError('invalid_grant', 'The authorization code was already used.') }
      await sql.query('update mcp_auth_codes set used_at = now() where code_hash = $1', [sha256(form.get('code')!)])
      if (code.expired || code.revoked || code.redirect_uri !== form.get('redirect_uri') ||
          !safeEqual(sha256(form.get('code_verifier') ?? ''), code.code_challenge)) {
        await revokeGrant(sql, code.grant_id)
        return new OAuthError('invalid_grant', 'The code has expired, or the redirect address or PKCE verifier does not match.')
      }
      return issue(sql, code.grant_id)
    }

    if (form.get('grant_type') === 'refresh_token') {
      const [token] = await sql.query<{ grant_id: string; client_id: string | null; used: boolean; reused: boolean; expired: boolean; revoked: boolean }>(
        `select t.grant_id, g.client_id, t.used_at is not null as used, t.used_at < now() - make_interval(secs => $2) as reused,
                t.expires_at < now() as expired, g.revoked_at is not null as revoked
         from mcp_tokens t join mcp_grants g on g.id = t.grant_id where t.token_hash = $1 and t.kind = 'refresh' for update of t`,
        [sha256(form.get('refresh_token') ?? ''), REUSE_GRACE_SECONDS])
      if (!token || token.client_id !== clientId || token.expired || token.revoked) return new OAuthError('invalid_grant', 'The refresh token is not valid.')
      if (token.reused) { await revokeGrant(sql, token.grant_id); return new OAuthError('invalid_grant', 'The refresh token was already used. The connection was closed for safety.') }
      if (!token.used) await sql.query('update mcp_tokens set used_at = now() where token_hash = $1', [sha256(form.get('refresh_token')!)])
      return issue(sql, token.grant_id)
    }
    throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.')
  })
  if (result instanceof OAuthError) throw result
  return result
}

/** RFC 7009: always succeeds, whether or not the token existed. */
export async function revokeToken(db: Database, form: URLSearchParams, authorization: string | undefined): Promise<void> {
  await db.asServer(async (sql) => {
    const clientId = await authenticateClient(sql, form, authorization)
    const [row] = await sql.query<{ grant_id: string }>(
      'select t.grant_id from mcp_tokens t join mcp_grants g on g.id = t.grant_id where t.token_hash = $1 and g.client_id = $2', [sha256(form.get('token') ?? ''), clientId])
    if (row) await revokeGrant(sql, row.grant_id)
  })
}

export async function verifyMcpToken(db: Database, appUrl: string, token: string): Promise<{ userId: string; grantId: string } | null> {
  return db.asServer(async (sql) => {
    const [row] = await sql.query<{ grant_id: string; user_id: string }>(
      `update mcp_grants g set last_used_at = now() from mcp_tokens t, app_owner o
       where t.token_hash = $1 and t.grant_id = g.id and t.kind = 'access' and (t.expires_at is null or t.expires_at > now())
         and g.revoked_at is null and g.resource = $2 and o.user_id = g.user_id
       returning g.id as grant_id, g.user_id`, [sha256(token), mcpResource(appUrl)])
    return row ? { userId: row.user_id, grantId: row.grant_id } : null
  })
}

// ------------------------------------------------------------------ management

export async function mcpStatus(db: Database, appUrl: string): Promise<McpStatus> {
  const rows = await db.asServer((sql) => sql.query<{ id: string; kind: 'oauth' | 'personal'; label: string; created_at: Date; last_used_at: Date | null }>(
    `select id, kind, label, created_at, last_used_at from mcp_grants g where revoked_at is null
       and exists (select 1 from mcp_tokens t where t.grant_id = g.id and t.used_at is null and (t.expires_at is null or t.expires_at > now()))
     order by created_at desc`))
  return {
    endpoint: mcpResource(appUrl),
    connections: rows.map((r) => ({ id: r.id, kind: r.kind, label: r.label, createdAt: r.created_at.toISOString(), lastUsedAt: r.last_used_at?.toISOString() ?? null })),
  }
}

/** For clients that send a fixed header instead of signing in. Shown once. */
export async function createPersonalToken(db: Database, appUrl: string, userId: string, label: string): Promise<string> {
  const token = `iv_pat_${randomToken()}`
  await db.asServer(async (sql) => {
    const [grant] = await sql.query<{ id: string }>(
      `insert into mcp_grants (kind, label, user_id, resource, scope) values ('personal', $1, $2::uuid, $3, $4) returning id`, [label, userId, mcpResource(appUrl), SCOPE])
    await sql.query(`insert into mcp_tokens (token_hash, grant_id, kind) values ($1, $2::uuid, 'access')`, [sha256(token), grant!.id])
  })
  return token
}

export async function revokeConnection(db: Database, id: string): Promise<void> {
  const rows = await db.asServer((sql) => sql.query('update mcp_grants set revoked_at = now() where id = $1::uuid and revoked_at is null returning id', [id]))
  if (rows.length === 0) throw notFound('Connection')
}

/** Housekeeping, run by the daily job. */
export function cleanUp(db: Database): Promise<void> {
  return db.asServer(async (sql) => {
    await sql.query(`delete from mcp_auth_codes where expires_at < now() - interval '1 day'`)
    await sql.query(`delete from mcp_tokens where expires_at < now() - interval '1 day' or (used_at < now() - interval '30 days')`)
    await sql.query(`delete from mcp_grants g where not exists (select 1 from mcp_tokens t where t.grant_id = g.id) and g.created_at < now() - interval '1 day'`)
    await sql.query(`delete from mcp_clients c where not exists (select 1 from mcp_grants g where g.client_id = c.client_id) and c.created_at < now() - interval '7 days'`)
    await sql.query(`delete from rate_limits where window_start < now() - interval '1 day'`)
    await sql.query(`delete from google_oauth_states where expires_at < now()`)
    await sql.query(`delete from sync_logs where created_at < now() - interval '90 days'`)
  })
}
