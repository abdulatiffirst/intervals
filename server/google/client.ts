/** Google OAuth and Calendar REST calls. Tokens are stored encrypted and never leave the server. */
import type { Database, Sql } from '../db/database.ts'
import type { GoogleConfig } from '../env.ts'
import { decrypt, encrypt } from '../crypto.ts'

/**
 * calendars     – create the "Intervals" calendar
 * events        – read, create, move and delete its events, and watch it for changes
 * calendarlist  – read calendar names, to find one that is still free
 */
export const GOOGLE_SCOPES = [
  'openid', 'email',
  'https://www.googleapis.com/auth/calendar.calendars',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
]
const API = 'https://www.googleapis.com/calendar/v3'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'

export interface GoogleDeps {
  db: Database
  config: GoogleConfig
  encryptionKey: Buffer
  appUrl: string
  now: () => Date
  fetch: typeof fetch
}

export class GoogleError extends Error {
  readonly status: number
  readonly reason: string
  constructor(status: number, reason: string, message: string) {
    super(message)
    this.status = status
    this.reason = reason
  }
}

export interface Integration {
  status: 'disconnected' | 'connected' | 'reauth_required' | 'calendar_missing'
  google_sub: string | null; google_email: string | null
  calendar_id: string | null; calendar_name: string | null
  refresh_token_enc: string | null; access_token_enc: string | null; access_expires_at: Date | null
  sync_token: string | null
  channel_id: string | null; channel_token_hash: string | null; channel_resource: string | null; channel_expires_at: Date | null
  last_synced_at: Date | null; last_error: string | null
}

export async function readIntegration(sql: Sql): Promise<Integration> {
  return (await sql.query<Integration>('select * from google_integration'))[0]!
}

export async function patchIntegration(sql: Sql, patch: Partial<Record<keyof Integration | 'scopes' | 'calendar_timezone', unknown>>): Promise<void> {
  const keys = Object.keys(patch) as (keyof typeof patch)[] // column names come from code, never from input
  await sql.query(`update google_integration set ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')}`,
    keys.map((k) => (patch[k] instanceof Date ? (patch[k] as Date).toISOString() : patch[k])))
}

export interface TokenResponse { access_token: string; expires_in: number; refresh_token?: string; scope?: string; id_token?: string }

export async function tokenRequest(d: GoogleDeps, params: Record<string, string>): Promise<TokenResponse> {
  const response = await d.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: d.config.clientId, client_secret: d.config.clientSecret, ...params }),
    signal: AbortSignal.timeout(15_000),
  })
  const body = (await response.json().catch(() => ({}))) as TokenResponse & { error?: string; error_description?: string }
  if (!response.ok) throw new GoogleError(response.status, body.error ?? 'token_error', body.error_description ?? 'Google refused the token request.')
  return body
}

async function accessToken(d: GoogleDeps, force: boolean): Promise<string> {
  const row = await d.db.asServer(readIntegration)
  if (!force && row.access_token_enc && row.access_expires_at && row.access_expires_at.getTime() > d.now().getTime() + 60_000) {
    return decrypt(d.encryptionKey, row.access_token_enc)
  }
  if (!row.refresh_token_enc) throw new GoogleError(401, 'invalid_grant', 'Google Calendar is not connected.')
  try {
    const t = await tokenRequest(d, { grant_type: 'refresh_token', refresh_token: decrypt(d.encryptionKey, row.refresh_token_enc) })
    await d.db.asServer((sql) => patchIntegration(sql, {
      access_token_enc: encrypt(d.encryptionKey, t.access_token),
      access_expires_at: new Date(d.now().getTime() + t.expires_in * 1000),
      ...(t.refresh_token ? { refresh_token_enc: encrypt(d.encryptionKey, t.refresh_token) } : {}),
    }))
    return t.access_token
  } catch (error) {
    if (error instanceof GoogleError && error.reason === 'invalid_grant') {
      // Revoked or expired: only the owner can fix this, by connecting again.
      await d.db.asServer((sql) => patchIntegration(sql, {
        status: 'reauth_required', access_token_enc: null, access_expires_at: null, refresh_token_enc: null,
        last_error: 'Google access was revoked or has expired. Connect again.',
      }))
    }
    throw error
  }
}

const RETRYABLE = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'backendError'])

export async function calendarApi<T>(d: GoogleDeps, method: string, path: string, options: { body?: unknown; ifMatch?: string } = {}): Promise<T> {
  let refreshed = false
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken(d, refreshed && attempt === 1)
    let response: Response
    try {
      response = await d.fetch(`${API}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(options.ifMatch ? { 'if-match': options.ifMatch } : {}),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (error) {
      if (attempt < 2) { await pause(attempt); continue }
      throw new GoogleError(0, 'network', `Google Calendar could not be reached: ${(error as Error).message}`)
    }
    if (response.ok) return (response.status === 204 ? undefined : await response.json().catch(() => undefined)) as T
    const body = (await response.json().catch(() => null)) as { error?: { message?: string; errors?: { reason?: string }[] } } | null
    const reason = body?.error?.errors?.[0]?.reason ?? String(response.status)
    if (response.status === 401 && !refreshed) { refreshed = true; attempt = 0; continue }
    if (attempt < 2 && (response.status === 429 || response.status >= 500 || RETRYABLE.has(reason))) { await pause(attempt); continue }
    throw new GoogleError(response.status, reason, body?.error?.message ?? `Google Calendar answered ${response.status}.`)
  }
}

const pause = (attempt: number) => new Promise((r) => setTimeout(r, 300 * 2 ** attempt + Math.random() * 200))
