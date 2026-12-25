/** Connecting and disconnecting Google Calendar. */
import type { GoogleStatus, SyncLog } from '../../shared/types.ts'
import type { Database } from '../db/database.ts'
import type { Env } from '../env.ts'
import { decrypt, encrypt, randomToken, safeEqual, sha256 } from '../crypto.ts'
import { AppError } from '../errors.ts'
import { readSettings } from '../services/settings.ts'
import { desiredEvent } from './event.ts'
import { calendarApi, GOOGLE_SCOPES, GoogleError, patchIntegration, readIntegration, tokenRequest, type GoogleDeps } from './client.ts'
import { log, stopChannel } from './sync.ts'

export const redirectUri = (appUrl: string) => `${appUrl}/api/google/callback`

export async function startConnect(d: GoogleDeps, userId: string): Promise<{ url: string; browserSecret: string }> {
  const state = randomToken()
  const verifier = randomToken(48)
  const browserSecret = randomToken()
  await d.db.asServer(async (sql) => {
    await sql.query('delete from google_oauth_states where expires_at < now()')
    await sql.query(`insert into google_oauth_states (state_hash, user_id, verifier_enc, browser_hash, expires_at) values ($1, $2::uuid, $3, $4, now() + interval '10 minutes')`,
      [sha256(state), userId, encrypt(d.encryptionKey, verifier), sha256(browserSecret)])
  })
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.search = new URLSearchParams({
    client_id: d.config.clientId, redirect_uri: redirectUri(d.appUrl), response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '), state, code_challenge: sha256(verifier), code_challenge_method: 'S256',
    access_type: 'offline', prompt: 'consent',
  }).toString()
  return { url: url.toString(), browserSecret }
}

/** Finish the redirect from Google. The state must exist, be unused, and belong to this same browser. */
export async function finishConnect(d: GoogleDeps, params: { code: string; state: string; browserSecret: string }): Promise<string> {
  const [row] = await d.db.asServer((sql) => sql.query<{ user_id: string; verifier_enc: string; browser_hash: string }>(
    'delete from google_oauth_states where state_hash = $1 and expires_at > now() returning user_id, verifier_enc, browser_hash', [sha256(params.state)]))
  if (!row || !safeEqual(row.browser_hash, sha256(params.browserSecret))) throw new AppError(400, 'state', 'The sign-in request is unknown or has expired.')

  const token = await tokenRequest(d, {
    grant_type: 'authorization_code', code: params.code, redirect_uri: redirectUri(d.appUrl), code_verifier: decrypt(d.encryptionKey, row.verifier_enc),
  })
  const granted = new Set((token.scope ?? '').split(' '))
  if (!GOOGLE_SCOPES.filter((s) => s.startsWith('https:')).every((s) => granted.has(s))) throw new AppError(400, 'scopes', 'Not all calendar permissions were granted.')
  if (!token.refresh_token) throw new AppError(400, 'no_refresh_token', 'Google did not return a refresh token.')
  // The id token came straight from Google over TLS, so its claims can be read without checking the signature.
  const claims = JSON.parse(Buffer.from(token.id_token?.split('.')[1] ?? '', 'base64url').toString() || '{}') as { sub?: string; email?: string }

  const previous = await d.db.asServer(readIntegration)
  await d.db.asServer((sql) => patchIntegration(sql, {
    refresh_token_enc: encrypt(d.encryptionKey, token.refresh_token!),
    access_token_enc: encrypt(d.encryptionKey, token.access_token),
    access_expires_at: new Date(d.now().getTime() + token.expires_in * 1000),
    scopes: token.scope ?? '', google_sub: claims.sub ?? null, google_email: claims.email ?? null,
  }))

  if (previous.calendar_id && previous.google_sub === (claims.sub ?? null) && (await calendarExists(d, previous.calendar_id))) {
    // Same account, calendar still there: pick up exactly where we left off.
    await d.db.asServer(async (sql) => {
      await patchIntegration(sql, { status: 'connected', sync_token: null, last_error: null })
      await log(sql, 'info', 'reconnected', `Reconnected to the calendar "${previous.calendar_name}".`)
    })
  } else {
    await createCalendar(d, row.user_id)
  }
  return row.user_id
}

async function calendarExists(d: GoogleDeps, id: string): Promise<boolean> {
  try {
    await calendarApi(d, 'GET', `/calendars/${encodeURIComponent(id)}`)
    return true
  } catch (error) {
    if (error instanceof GoogleError && (error.status === 404 || error.status === 410)) return false
    throw error
  }
}

export function freeCalendarName(taken: Iterable<string>): string {
  const names = new Set([...taken].map((n) => n.trim().toLowerCase()))
  if (!names.has('intervals')) return 'Intervals'
  let n = 1
  while (names.has(`intervals-${n}`)) n++
  return `Intervals-${n}`
}

/** Always makes a new calendar; an existing one with the same name is never reused. */
export async function createCalendar(d: GoogleDeps, userId: string): Promise<void> {
  const names: string[] = []
  let page: string | undefined
  do {
    const query = new URLSearchParams({ maxResults: '250', showHidden: 'true', ...(page ? { pageToken: page } : {}) })
    const body = await calendarApi<{ items?: { summary?: string; summaryOverride?: string }[]; nextPageToken?: string }>(d, 'GET', `/users/me/calendarList?${query}`)
    for (const c of body.items ?? []) names.push(c.summary ?? '', c.summaryOverride ?? '')
    page = body.nextPageToken
  } while (page)
  const { timezone } = await d.db.asUser(userId, readSettings)
  const name = freeCalendarName(names)
  const calendar = await calendarApi<{ id: string }>(d, 'POST', '/calendars', {
    body: { summary: name, timeZone: timezone, description: 'Review schedule from Intervals. Move an event to reschedule its review.' },
  })
  await d.db.asServer(async (sql) => {
    await sql.query('delete from calendar_events') // associations with a calendar that is gone or belongs to another account
    await patchIntegration(sql, {
      status: 'connected', calendar_id: calendar.id, calendar_name: name, calendar_timezone: timezone, sync_token: null, last_error: null,
      channel_id: null, channel_token_hash: null, channel_resource: null, channel_expires_at: null,
    })
    await log(sql, 'info', 'calendar_created', `Created the Google calendar "${name}".`)
  })
}

/** Stops synchronising. The calendar, its events and our associations all stay for the next connection. */
export async function disconnect(d: GoogleDeps): Promise<void> {
  const row = await d.db.asServer(readIntegration)
  if (row.status === 'disconnected') return
  if (row.channel_id && row.refresh_token_enc) await stopChannel(d, row.channel_id, row.channel_resource)
  if (row.refresh_token_enc) {
    await d.fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: decrypt(d.encryptionKey, row.refresh_token_enc) }), signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined)
  }
  await d.db.asServer(async (sql) => {
    await patchIntegration(sql, {
      status: 'disconnected', refresh_token_enc: null, access_token_enc: null, access_expires_at: null, sync_token: null, last_error: null,
      channel_id: null, channel_token_hash: null, channel_resource: null, channel_expires_at: null,
    })
    await log(sql, 'info', 'disconnected', 'Google Calendar was disconnected. The calendar and its events were kept.')
  })
}

export async function googleStatus(db: Database, env: Env, userId: string, now: Date): Promise<GoogleStatus> {
  const row = await db.asServer(readIntegration)
  const topics = await db.asUser(userId, (sql) => sql.query<{
    id: string; title: string; importance: number; minutes: number; category: string | null; next_review_at: Date; synced_hash: string | null; last_error: string | null
  }>(`select t.id, t.title, t.importance, t.review_duration_minutes as minutes, c.name as category, s.next_review_at, e.synced_hash, e.last_error
      from topics t join review_schedules s on s.topic_id = t.id left join categories c on c.id = t.category_id
      left join calendar_events e on e.topic_id = t.id where t.archived_at is null`))
  const counts = { synced: 0, pending: 0, error: 0 }
  if (row.status !== 'disconnected') {
    for (const t of topics) {
      const { hash } = desiredEvent({ id: t.id, title: t.title, importance: t.importance, reviewDurationMinutes: t.minutes, categoryName: t.category, nextReviewAt: t.next_review_at }, env.appUrl)
      counts[t.synced_hash === hash ? 'synced' : t.last_error ? 'error' : 'pending']++
    }
  }
  return {
    configured: env.google !== null, missing: env.googleMissing, status: row.status, email: row.google_email,
    calendarName: row.calendar_name, lastSyncedAt: row.last_synced_at?.toISOString() ?? null, lastError: row.last_error,
    webhookActive: Boolean(row.channel_expires_at && row.channel_expires_at > now), counts, redirectUri: redirectUri(env.appUrl),
  }
}

export function syncLogs(db: Database, userId: string): Promise<SyncLog[]> {
  return db.asUser(userId, async (sql) =>
    (await sql.query<Omit<SyncLog, 'createdAt'> & { created_at: Date }>('select id::int, created_at, level, event, message from sync_logs order by id desc limit 50'))
      .map(({ created_at, ...rest }) => ({ ...rest, createdAt: created_at.toISOString() })))
}
