/**
 * Two-way synchronisation with Google Calendar.
 *
 * Pull first (what did you change in Google?), then push (what does Google not
 * know yet?). Both halves compare states instead of replaying commands, so an
 * interrupted or repeated run always ends in the same place.
 */
import { randomUUID } from 'node:crypto'
import type { Sql } from '../db/database.ts'
import { localTime, zonedToUtc } from '../../shared/time.ts'
import { readSettings } from '../services/settings.ts'
import { moveToAnotherDay, reschedule } from '../services/schedule.ts'
import { randomToken, sha256 } from '../crypto.ts'
import { desiredEvent } from './event.ts'
import { calendarApi, GoogleError, patchIntegration, readIntegration, type GoogleDeps } from './client.ts'

interface GoogleEvent {
  id: string
  status: string
  etag: string
  updated?: string
  start?: { dateTime?: string; date?: string; timeZone?: string }
}
interface EventRow { id: string; topic_id: string | null; google_event_id: string; created_remotely: boolean; etag: string | null; synced_start_at: Date | null }

export interface SyncResult { ran: boolean; pulled: number; pushed: number; failed: number; error: string | null }

const LEASE_SECONDS = 90
const BUDGET_MS = 40_000
const newEventId = () => `iv${randomUUID().replaceAll('-', '')}` // allowed alphabet: a-v and 0-9

export async function log(sql: Sql, level: 'info' | 'warning' | 'error', event: string, message: string, topicId: string | null = null): Promise<void> {
  await sql.query('insert into sync_logs (level, event, message, topic_id) values ($1, $2, $3, $4::uuid)', [level, event, message.slice(0, 1000), topicId])
}

async function takeLease(d: GoogleDeps): Promise<string | null> {
  const id = randomUUID()
  for (let i = 0; i < 6; i++) {
    const got = await d.db.asServer((sql) => sql.query(
      `update google_integration set lease_id = $1::uuid, lease_until = now() + make_interval(secs => $2)
       where status = 'connected' and (lease_until is null or lease_until < now()) returning 1`, [id, LEASE_SECONDS]))
    if (got.length > 0) return id
    if ((await d.db.asServer(readIntegration)).status !== 'connected') return null
    await new Promise((r) => setTimeout(r, 500)) // another run is busy; what we need may have come after it started
  }
  return null
}

export async function syncCalendar(d: GoogleDeps, userId: string): Promise<SyncResult> {
  const result: SyncResult = { ran: false, pulled: 0, pushed: 0, failed: 0, error: null }
  const lease = await takeLease(d)
  if (!lease) return result
  result.ran = true
  const deadline = Date.now() + BUDGET_MS
  try {
    result.pulled += await pull(d, userId)
    let push = await pushAll(d, userId, deadline)
    if (push.stale) { // Google changed while we were writing: read that change, then try once more
      result.pulled += await pull(d, userId)
      const again = await pushAll(d, userId, deadline)
      push = { pushed: push.pushed + again.pushed, failed: again.failed, stale: again.stale }
    }
    result.pushed = push.pushed
    result.failed = push.failed
    await renewChannel(d)
    await d.db.asServer((sql) => patchIntegration(sql, { last_synced_at: d.now(), last_error: null }))
  } catch (error) {
    result.error = error instanceof Error ? error.message : String(error)
    await d.db.asServer(async (sql) => {
      if (error instanceof GoogleError && (error.status === 404 || error.reason === 'notFound')) {
        result.error = 'The Intervals calendar no longer exists in Google.'
        await patchIntegration(sql, { status: 'calendar_missing', sync_token: null })
      }
      await patchIntegration(sql, { last_error: result.error })
      await log(sql, 'error', 'sync_failed', result.error!)
    })
  } finally {
    await d.db.asServer((sql) => sql.query('update google_integration set lease_until = null, lease_id = null where lease_id = $1::uuid', [lease]))
  }
  return result
}

// ------------------------------------------------------------------ pull

async function pull(d: GoogleDeps, userId: string): Promise<number> {
  const { calendar_id: calendarId, sync_token: token } = await d.db.asServer(readIntegration)
  const base = `/calendars/${encodeURIComponent(calendarId!)}/events`
  const seen = new Set<string>()
  let changes = 0
  let page: string | undefined
  let full = token === null

  for (;;) {
    const query = new URLSearchParams({ maxResults: '250', showDeleted: 'true' })
    if (!full) query.set('syncToken', token!)
    if (page) query.set('pageToken', page)
    let body: { items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string }
    try {
      body = await calendarApi(d, 'GET', `${base}?${query}`)
    } catch (error) {
      if (error instanceof GoogleError && error.status === 410 && !full) {
        full = true; page = undefined; seen.clear()
        await d.db.asServer(async (sql) => {
          await patchIntegration(sql, { sync_token: null })
          await log(sql, 'warning', 'full_resync', 'Google expired the sync token. Reading the whole calendar again.')
        })
        continue
      }
      throw error
    }
    for (const event of body.items ?? []) {
      seen.add(event.id)
      if (await d.db.asUser(userId, (sql) => applyRemote(sql, d, event))) changes++
    }
    if (body.nextPageToken) { page = body.nextPageToken; continue }

    if (full) {
      // A complete listing without an event we created means it is gone.
      const rows = await d.db.asServer((sql) => sql.query<EventRow>('select * from calendar_events where created_remotely'))
      for (const row of rows.filter((r) => !seen.has(r.google_event_id))) {
        if (await d.db.asUser(userId, (sql) => applyRemote(sql, d, { id: row.google_event_id, status: 'cancelled', etag: '' }))) changes++
      }
    }
    // Saved last: if anything above failed, the same changes are read again next time.
    if (body.nextSyncToken) await d.db.asServer((sql) => patchIntegration(sql, { sync_token: body.nextSyncToken }))
    return changes
  }
}

/** Apply one changed Google event. Only the date of the next review can change; memory and history never do. */
async function applyRemote(sql: Sql, d: GoogleDeps, event: GoogleEvent): Promise<boolean> {
  const [row] = await sql.query<EventRow & {
    title: string | null; archived: boolean; next_review_at: Date | null; source: string | null; changed_at: Date | null
  }>(
    `select e.*, t.title, t.archived_at is not null as archived, s.next_review_at, s.source, s.updated_at as changed_at
     from calendar_events e left join topics t on t.id = e.topic_id left join review_schedules s on s.topic_id = e.topic_id
     where e.google_event_id = $1 for update of e`, [event.id])
  if (!row) return false // not one of ours: an event you added yourself, or a copy
  const now = d.now()

  if (event.status === 'cancelled') {
    if (!row.topic_id || row.archived) {
      await sql.query('delete from calendar_events where id = $1::uuid', [row.id])
      return false
    }
    const settings = await readSettings(sql)
    const at = await moveToAnotherDay(sql, settings, now, row.topic_id)
    // Google never frees a deleted event's id, so the replacement gets a new one.
    await sql.query(
      `update calendar_events set google_event_id = $2, created_remotely = false, etag = null, synced_start_at = null,
         synced_hash = null, attempts = 0, last_error = null where id = $1::uuid`, [row.id, newEventId()])
    await log(sql, 'info', 'event_deleted', `"${row.title}" was deleted in Google Calendar and moved to ${at.toISOString()}.`, row.topic_id)
    return true
  }

  if (event.etag === row.etag || !row.topic_id || row.archived) return false // our own last write

  const settings = await readSettings(sql)
  const start = event.start?.dateTime ? new Date(event.start.dateTime)
    : event.start?.date ? zonedToUtc(event.start.date, localTime(row.next_review_at!, settings.timezone), settings.timezone)
    : null
  // Remember the version we have seen, and make the push step compare again:
  // it restores the title, text and duration if those were edited in Google.
  const accept = () => sql.query('update calendar_events set etag = $2, synced_start_at = $3::timestamptz, synced_hash = null, created_remotely = true where id = $1::uuid',
    [row.id, event.etag, start?.toISOString() ?? null])

  const movedInGoogle = start !== null && start.getTime() !== row.synced_start_at?.getTime()
  // Without a recorded start we never saw our own write succeed; the difference is ours, not a move.
  if (!movedInGoogle || row.synced_start_at === null || start.getTime() === row.next_review_at!.getTime()) { await accept(); return false }

  const changedHere = row.next_review_at!.getTime() !== row.synced_start_at.getTime()
  const automatic = ['missed', 'capacity', 'event_deleted'].includes(row.source!)
  if (changedHere && !automatic && event.updated && row.changed_at! > new Date(event.updated)) {
    await accept()
    await log(sql, 'warning', 'conflict', `"${row.title}" was changed in both places. The later change, made in Intervals, was kept.`, row.topic_id)
    return false
  }
  const at = await reschedule(sql, settings, now, row.topic_id, start, 'next', 'google')
  await accept()
  await log(sql, at.getTime() === start.getTime() ? 'info' : 'warning', 'event_moved',
    at.getTime() === start.getTime()
      ? `"${row.title}" was moved in Google Calendar to ${at.toISOString()}.`
      : `"${row.title}" was moved in Google Calendar to a day that is full or already over. It was placed on ${at.toISOString()}.`, row.topic_id)
  return true
}

// ------------------------------------------------------------------ push

interface PushRow {
  id: string; title: string; importance: number; review_duration_minutes: number; category: string | null; next_review_at: Date
  event_row: string; google_event_id: string; created_remotely: boolean; etag: string | null; synced_hash: string | null
}

async function pushAll(d: GoogleDeps, userId: string, deadline: number): Promise<{ pushed: number; failed: number; stale: boolean }> {
  const out = { pushed: 0, failed: 0, stale: false }
  const { calendar_id: calendarId } = await d.db.asServer(readIntegration)
  const base = `/calendars/${encodeURIComponent(calendarId!)}/events`

  // Events whose topic was deleted or archived.
  const orphans = await d.db.asUser(userId, (sql) => sql.query<EventRow>(
    `select e.* from calendar_events e left join topics t on t.id = e.topic_id where t.id is null or t.archived_at is not null`))
  for (const row of orphans) {
    if (Date.now() > deadline) return out
    try {
      await calendarApi(d, 'DELETE', `${base}/${row.google_event_id}`)
    } catch (error) {
      if (!(error instanceof GoogleError)) throw error
      if (error.status !== 404 && error.status !== 410) {
        if (fatal(error)) throw error
        out.failed++
        continue
      }
    }
    await d.db.asUser(userId, (sql) => sql.query('delete from calendar_events where id = $1::uuid', [row.id]))
    out.pushed++
  }

  // Reserve an event id before talking to Google: a retry reuses it, so Google rejects the duplicate.
  const rows = await d.db.asUser(userId, async (sql) => {
    const missing = await sql.query<{ id: string }>(
      'select t.id from topics t where t.archived_at is null and not exists (select 1 from calendar_events e where e.topic_id = t.id)')
    for (const { id } of missing) {
      await sql.query('insert into calendar_events (topic_id, google_event_id) values ($1::uuid, $2) on conflict (topic_id) do nothing', [id, newEventId()])
    }
    return sql.query<PushRow>(
      `select t.id, t.title, t.importance, t.review_duration_minutes, c.name as category, s.next_review_at,
              e.id as event_row, e.google_event_id, e.created_remotely, e.etag, e.synced_hash
       from topics t join review_schedules s on s.topic_id = t.id join calendar_events e on e.topic_id = t.id
       left join categories c on c.id = t.category_id where t.archived_at is null order by s.next_review_at`)
  })

  for (const row of rows) {
    const wanted = desiredEvent({
      id: row.id, title: row.title, importance: row.importance, reviewDurationMinutes: row.review_duration_minutes,
      categoryName: row.category, nextReviewAt: row.next_review_at,
    }, d.appUrl)
    if (row.synced_hash === wanted.hash) continue
    if (Date.now() > deadline) return out // the rest stays pending for the next run
    const body = {
      id: row.google_event_id, status: 'confirmed', summary: wanted.summary, description: wanted.description,
      // "date: null" turns an event that was made all-day back into a timed one.
      start: { dateTime: wanted.start.toISOString(), timeZone: 'UTC', ...(row.created_remotely ? { date: null } : {}) },
      end: { dateTime: wanted.end.toISOString(), timeZone: 'UTC', ...(row.created_remotely ? { date: null } : {}) },
      extendedProperties: { private: { intervalsTopicId: row.id } },
    }
    try {
      const saved = await write(d, base, row, body)
      if (saved === 'stale') { out.stale = true; continue }
      await d.db.asUser(userId, (sql) => sql.query(
        `update calendar_events set created_remotely = true, etag = $2, synced_start_at = $3::timestamptz, synced_hash = $4, attempts = 0, last_error = null
         where id = $1::uuid and google_event_id = $5`, [row.event_row, saved.etag, wanted.start.toISOString(), wanted.hash, row.google_event_id]))
      out.pushed++
    } catch (error) {
      if (!(error instanceof GoogleError) || fatal(error)) throw error
      out.failed++
      await d.db.asUser(userId, async (sql) => {
        await sql.query('update calendar_events set attempts = attempts + 1, last_error = $2 where id = $1::uuid', [row.event_row, error.message.slice(0, 500)])
        await log(sql, 'error', 'push_failed', `"${row.title}": ${error.message}`, row.id)
      })
    }
  }
  return out
}

const fatal = (e: GoogleError) => e.status === 0 || e.status === 401 || e.status === 429 || e.reason === 'invalid_grant' || /rateLimit|quota/i.test(e.reason)

async function write(d: GoogleDeps, base: string, row: PushRow, body: object): Promise<GoogleEvent | 'stale'> {
  if (!row.created_remotely) {
    try {
      return await calendarApi<GoogleEvent>(d, 'POST', base, { body })
    } catch (error) {
      if (!(error instanceof GoogleError) || error.status !== 409) throw error
      // The id exists: an earlier attempt got through but its answer was lost. Update that event.
      return calendarApi<GoogleEvent>(d, 'PATCH', `${base}/${row.google_event_id}`, { body })
    }
  }
  try {
    return await calendarApi<GoogleEvent>(d, 'PATCH', `${base}/${row.google_event_id}`, { body, ifMatch: row.etag ?? undefined })
  } catch (error) {
    // Changed or deleted in Google since we last looked: that change is read before anything is overwritten.
    if (error instanceof GoogleError && [404, 410, 412].includes(error.status)) return 'stale'
    throw error
  }
}

// ------------------------------------------------------------------ push notifications

/** Google can only notify a public https address; elsewhere the periodic check does the work. */
async function renewChannel(d: GoogleDeps): Promise<void> {
  const row = await d.db.asServer(readIntegration)
  const host = new URL(d.appUrl)
  if (host.protocol !== 'https:') return
  if (row.channel_expires_at && row.channel_expires_at.getTime() > d.now().getTime() + 2 * 86_400_000) return
  const id = randomUUID()
  const token = randomToken()
  try {
    const channel = await calendarApi<{ resourceId: string; expiration?: string }>(d, 'POST', `/calendars/${encodeURIComponent(row.calendar_id!)}/events/watch`, {
      body: { id, type: 'web_hook', address: `${d.appUrl}/api/google/webhook`, token },
    })
    await d.db.asServer((sql) => patchIntegration(sql, {
      channel_id: id, channel_token_hash: sha256(token), channel_resource: channel.resourceId,
      channel_expires_at: new Date(Number(channel.expiration ?? d.now().getTime() + 7 * 86_400_000)),
    }))
    if (row.channel_id) await stopChannel(d, row.channel_id, row.channel_resource)
  } catch (error) {
    if (error instanceof GoogleError && error.reason === 'invalid_grant') throw error
    await d.db.asServer((sql) => log(sql, 'warning', 'webhook', `Google did not accept change notifications: ${(error as Error).message}. Periodic checks continue.`))
  }
}

export async function stopChannel(d: GoogleDeps, id: string, resourceId: string | null): Promise<void> {
  try {
    await calendarApi(d, 'POST', '/channels/stop', { body: { id, resourceId } })
  } catch { /* It expires on its own, and notifications with an old id are ignored. */ }
}
