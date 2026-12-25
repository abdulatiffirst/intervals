import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { FakeGoogle } from '../fake-google.ts'
import type { LocalDatabase } from '../../server/db/pglite.ts'
import { newDatabase, resetDatabase, review, setup, type Setup } from '../helpers.ts'

let s: Setup
let g: FakeGoogle
let db: LocalDatabase
beforeAll(async () => { db = await newDatabase() })
afterAll(() => db.close())
beforeEach(async () => {
  await s?.settle()
  await resetDatabase(db)
  g = new FakeGoogle(() => s.time.at)
  s = await setup({ db, google: true, fetch: ((...a: Parameters<typeof fetch>) => g.fetch(...a)) as typeof fetch })
})

const begin = async () => {
  const start = await s.call('POST', '/api/google/connect')
  return { url: new URL(start.body.url), cookie: start.headers.get('set-cookie')!.split(';')[0]! }
}
const connect = async () => {
  const { url, cookie } = await begin()
  const back = await s.call('GET', `/api/google/callback?code=c&state=${url.searchParams.get('state')}`, undefined, { cookie })
  await s.settle()
  return new URL(back.headers.get('location')!).searchParams.get('google')
}
const create = async (body: object) => { const t = (await s.call('POST', '/api/topics', body)).body; await s.settle(); return t }
const topic = async (id: string) => (await s.call('GET', `/api/topics/${id}`)).body
const sync = async () => (await s.call('POST', '/api/google/sync')).body
const google = async () => (await s.call('GET', '/api/google')).body
const secs = (iso: string) => iso.replace('.000Z', 'Z')

describe('OAuth', () => {
  it('asks for offline access with state and PKCE, and never shows the secret', async () => {
    const { url } = await begin()
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ redirect_uri: 'http://localhost:5173/api/google/callback', access_type: 'offline', code_challenge_method: 'S256', response_type: 'code' })
    expect(url.href).not.toContain('secret')
  })
  it('accepts a state once, and only in the browser that started', async () => {
    const { url, cookie } = await begin()
    const state = url.searchParams.get('state')
    const go = async (c?: string, st = state) => new URL((await s.call('GET', `/api/google/callback?code=c&state=${st}`, undefined, c ? { cookie: c } : {})).headers.get('location')!).searchParams.get('google')
    expect(await go()).toBe('state')
    expect(await go(cookie, 'forged')).toBe('state')
    expect(await go(cookie)).toBe('connected')
    expect(await go(cookie)).toBe('state')
    const other = await begin()
    expect(await go('intervals_google=stolen', other.url.searchParams.get('state'))).toBe('state')
  })
  it('stores tokens encrypted only', async () => {
    await connect()
    const [row] = (await s.db.raw.query<any>('select * from intervals.google_integration')).rows
    expect(row.refresh_token_enc).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/)
    expect(JSON.stringify((await google()))).not.toMatch(/_enc|"rt"|"at"/)
  })
  it('stops when permissions were unticked', async () => {
    g.grantedScopes = 'openid email'
    expect(await connect()).toBe('scopes')
    expect((await google()).status).toBe('disconnected')
  })
  it('asks to reconnect when access was revoked', async () => {
    await connect()
    g.revoked = true
    s.time.plusDays(1)
    await sync()
    expect(await google()).toMatchObject({ status: 'reauth_required' })
  })
})

describe('calendar and events', () => {
  it('creates its own calendar with the first free name', async () => {
    g.addCalendar('Intervals'); g.addCalendar('Intervals-1')
    expect(await connect()).toBe('connected')
    expect(g.calendar.summary).toBe('Intervals-2')
  })
  it('creates one event per topic with title, time and duration', async () => {
    const before = await create({ title: 'Before', reviewDurationMinutes: 35 })
    await connect()
    const after = await create({ title: 'After' })
    expect(g.live()).toHaveLength(2)
    const e = g.eventFor('Before')
    expect(e.start.dateTime).toBe(secs(before.schedule.nextReviewAt))
    expect(Date.parse(e.end.dateTime) - Date.parse(e.start.dateTime)).toBe(35 * 60_000)
    expect(e.description).toContain(`/topics/${before.id}`)
    expect((await topic(after.id)).calendar.status).toBe('synced')
    expect(await google()).toMatchObject({ status: 'connected', counts: { synced: 2, pending: 0, error: 0 } })
  })
  it('writes the event in the language of the app', async () => {
    await connect()
    const t = await create({ title: 'A' })
    expect(g.eventFor('A').description).toMatch(/^Importance: 3\/5\nReview: /)
    await s.call('PATCH', '/api/settings', { language: 'ru' }); await s.settle()
    expect(g.eventFor('A').description).toMatch(/^Важность: 3\/5\nПовторить: /)
    expect((await topic(t.id)).calendar.status).toBe('synced')
    expect((await google()).counts).toEqual({ synced: 1, pending: 0, error: 0 })
  })
  it('writes nothing when nothing changed', async () => {
    await connect(); await create({ title: 'A' }); await sync()
    g.requests = []
    await sync()
    expect(g.requests.filter((r) => r.method !== 'GET')).toEqual([])
  })
  it('updates the event after a review, a manual move, a new title and a new duration', async () => {
    await connect()
    const t = await create({ title: 'A' })
    const next = (await s.call('POST', '/api/reviews', review(t.id, 3))).body.topic.schedule.nextReviewAt
    await s.settle()
    expect(g.eventFor('A').start.dateTime).toBe(secs(next))
    await s.call('PUT', `/api/topics/${t.id}/schedule`, { nextReviewAt: '2026-03-20T12:00:00Z' })
    await s.call('PATCH', `/api/topics/${t.id}`, { title: 'B', reviewDurationMinutes: 60 })
    await s.settle()
    expect(g.live()).toHaveLength(1)
    expect(g.eventFor('B')).toMatchObject({ start: { dateTime: '2026-03-20T12:00:00Z' }, end: { dateTime: '2026-03-20T13:00:00Z' } })
  })
  it('removes the event of an archived or deleted topic and brings it back on restore', async () => {
    await connect()
    const a = await create({ title: 'A' }); const b = await create({ title: 'B' })
    await s.call('PUT', `/api/topics/${a.id}/archived`, { archived: true })
    await s.call('DELETE', `/api/topics/${b.id}`)
    await s.settle()
    expect(g.live()).toEqual([])
    await s.call('PUT', `/api/topics/${a.id}/archived`, { archived: false })
    await s.settle()
    expect(g.live().map((e) => e.summary)).toEqual(['A'])
  })
})

describe('changes made in Google', () => {
  it('moves the review and leaves memory and history untouched', async () => {
    await connect()
    const t = await create({ title: 'A' })
    await s.call('POST', '/api/reviews', review(t.id, 3)); await s.settle()
    const before = await topic(t.id)
    g.move(g.eventFor('A').id, '2026-03-15T14:30:00Z')
    expect((await sync()).pulled).toBe(1)
    const after = await topic(t.id)
    expect(after.schedule).toEqual({ nextReviewAt: '2026-03-15T14:30:00.000Z', isManual: true, source: 'google' })
    expect(after.memory).toEqual(before.memory)
    expect((await s.call('GET', '/api/reviews')).body).toHaveLength(1)
    expect((await sync()).pulled).toBe(0)
  })
  it('uses the next free day when the target day is full or over', async () => {
    await s.call('PATCH', '/api/settings', { maxReviewsPerDay: 1 })
    await connect()
    const a = await create({ title: 'A', nextReviewAt: '2026-03-10T09:00:00Z' })
    const b = await create({ title: 'B', nextReviewAt: '2026-03-12T09:00:00Z' })
    g.move(g.eventFor('B').id, '2026-03-10T18:00:00Z')
    await sync()
    expect((await topic(b.id)).schedule.nextReviewAt).toBe('2026-03-11T18:00:00.000Z')
    expect((await topic(a.id)).schedule.nextReviewAt).toBe('2026-03-10T09:00:00.000Z')
    expect(g.eventFor('B').start.dateTime).toBe('2026-03-11T18:00:00Z')
    g.move(g.eventFor('A').id, '2026-02-01T09:00:00Z')
    await sync()
    expect((await topic(a.id)).schedule.nextReviewAt).toBe('2026-03-02T09:00:00.000Z')
  })
  it('replaces a deleted event on another day and keeps the topic and its history', async () => {
    await connect()
    const t = await create({ title: 'A' })
    await s.call('POST', '/api/reviews', review(t.id, 3)); await s.settle()
    const before = await topic(t.id)
    const old = g.eventFor('A')
    g.remove(old.id)
    await sync()
    const after = await topic(t.id)
    expect(Date.parse(after.schedule.nextReviewAt) - Date.parse(before.schedule.nextReviewAt)).toBe(86_400_000)
    expect(after.memory).toEqual(before.memory)
    expect(g.live()).toHaveLength(1)
    expect(g.eventFor('A').id).not.toBe(old.id)
    await sync()
    expect((await topic(t.id)).schedule).toEqual(after.schedule)
  })
  it('restores title and duration, and turns an all-day event back into a timed one', async () => {
    await connect()
    const t = await create({ title: 'A', nextReviewAt: '2026-03-10T09:00:00Z' })
    const id = g.eventFor('A').id
    g.edit(id, { summary: 'Renamed', end: { dateTime: '2026-03-10T15:00:00Z' } })
    await sync()
    expect(g.eventFor('A')).toMatchObject({ end: { dateTime: '2026-03-10T09:20:00Z' } })
    g.edit(id, { start: { date: '2026-03-18' }, end: { date: '2026-03-19' } })
    await sync()
    expect((await topic(t.id)).schedule.nextReviewAt).toBe('2026-03-18T09:00:00.000Z')
    expect(g.eventFor('A').start.dateTime).toBe('2026-03-18T09:00:00Z')
  })
  it('ignores events that are not ours', async () => {
    await connect()
    g.calendar.events.set('mine', { id: 'mine', status: 'confirmed', etag: 'x', updated: s.time.at.toISOString(), summary: 'Dentist', start: { dateTime: '2026-03-03T09:00:00Z' }, end: {}, seq: ++g.seq })
    expect(await sync()).toMatchObject({ pulled: 0, error: null })
    expect(g.eventFor('Dentist')).toBeTruthy()
  })
  it('keeps the later change when both sides moved the review', async () => {
    await connect()
    const t = await create({ title: 'A', nextReviewAt: '2026-03-10T09:00:00Z' })
    const edit = async (iso: string) => { g.intercept = () => new Response('{}', { status: 400 }); await s.call('PUT', `/api/topics/${t.id}/schedule`, { nextReviewAt: iso }); await s.settle(); g.intercept = null }
    // schedule timestamps come from the database clock, so Google's are placed around the real time
    await edit('2026-03-11T09:00:00Z')
    g.move(g.eventFor('A').id, '2026-03-12T09:00:00Z'); g.eventFor('A').updated = new Date(Date.now() - 60_000).toISOString()
    await sync()
    expect((await topic(t.id)).schedule.nextReviewAt).toBe('2026-03-11T09:00:00.000Z')
    expect(g.eventFor('A').start.dateTime).toBe('2026-03-11T09:00:00Z')
    await edit('2026-03-13T09:00:00Z')
    g.move(g.eventFor('A').id, '2026-03-14T09:00:00Z'); g.eventFor('A').updated = new Date(Date.now() + 60_000).toISOString()
    await sync()
    expect((await topic(t.id)).schedule.nextReviewAt).toBe('2026-03-14T09:00:00.000Z')
  })
  it('does not lose a move in Google when the old date passes before the next sync', async () => {
    await connect()
    const t = await create({ title: 'A', nextReviewAt: '2026-03-03T09:00:00Z' })
    g.move(g.eventFor('A').id, '2026-03-20T09:00:00Z'); g.eventFor('A').updated = new Date(Date.now() - 60_000).toISOString()
    s.time.set('2026-03-05T08:00:00Z')
    expect((await topic(t.id)).schedule.source).toBe('missed')
    await sync()
    expect((await topic(t.id)).schedule.nextReviewAt).toBe('2026-03-20T09:00:00.000Z')
  })
  it('verifies notifications before acting on them', async () => {
    const hook = (id: string, token: string) => s.app.request('/api/google/webhook', { method: 'POST', headers: { host: 'localhost', 'x-goog-channel-id': id, 'x-goog-channel-token': token, 'x-goog-resource-state': 'exists' } })
    await connect()
    expect((await hook('a', 'b')).status).toBe(404)
  })
})

describe('reliability', () => {
  it('reads everything again when the sync token expires, without duplicates', async () => {
    await connect()
    const t = await create({ title: 'A' }); await create({ title: 'B' }); await create({ title: 'C' }); await create({ title: 'D' })
    g.move(g.eventFor('A').id, '2026-03-21T10:00:00Z')
    g.calendar.events.delete(g.eventFor('B').id) // vanished without a tombstone
    g.expireSyncTokens()
    expect(await sync()).toMatchObject({ pulled: 2, error: null })
    expect((await topic(t.id)).schedule.nextReviewAt).toBe('2026-03-21T10:00:00.000Z')
    expect(g.live().map((e) => e.summary).sort()).toEqual(['A', 'B', 'C', 'D'])
    const logs = (await s.call('GET', '/api/google/logs')).body
    expect(logs.map((l: any) => l.event)).toContain('full_resync')
    expect(logs.find((l: any) => l.event === 'event_moved').details).toEqual({ title: 'A', at: '2026-03-21T10:00:00.000Z' })
  })
  it('does not create a second event when the first answer was lost', async () => {
    await connect()
    g.intercept = (m, p) => (m === 'POST' && p.endsWith('/events') ? 'lose' : undefined)
    const t = await create({ title: 'A' })
    g.intercept = null
    await sync()
    expect(g.live()).toHaveLength(1)
    expect((await topic(t.id)).calendar.status).toBe('synced')
  })
  it('adopts the event at once when only the first answer was lost', async () => {
    await connect()
    let lost = false
    g.intercept = (m, p) => { if (m === 'POST' && p.endsWith('/events') && !lost) { lost = true; return 'lose' } return undefined }
    const t = await create({ title: 'A' })
    expect(lost).toBe(true)
    expect(g.live()).toHaveLength(1)
    expect((await topic(t.id)).calendar.status).toBe('synced')
  })
  it('keeps a failed update pending, and finishes it later', async () => {
    await connect()
    const t = await create({ title: 'A' })
    g.intercept = (m) => (m === 'PATCH' ? new Response(JSON.stringify({ error: { message: 'nope' } }), { status: 400 }) : undefined)
    const r = await s.call('POST', '/api/reviews', review(t.id, 3))
    expect(r.status).toBe(201) // the review itself never depends on Google
    await s.settle()
    expect((await topic(t.id)).calendar).toEqual({ status: 'error', error: 'nope' })
    g.intercept = null
    await sync()
    expect((await topic(t.id)).calendar.status).toBe('synced')
  })
  it('never runs twice at once', async () => {
    await connect()
    for (let i = 0; i < 5; i++) await s.call('POST', '/api/topics', { title: `t${i}` })
    await Promise.all([sync(), sync(), sync()]); await s.settle()
    expect(g.live()).toHaveLength(5)
  })
  it('keeps the calendar on disconnect and picks it up again on reconnect', async () => {
    await connect()
    const a = await create({ title: 'A', nextReviewAt: '2026-03-10T09:00:00Z' }); await create({ title: 'B' })
    const cal = g.calendar.id
    await s.call('POST', '/api/google/disconnect')
    expect(g.live()).toHaveLength(2)
    expect((await topic(a.id)).calendar.status).toBe('off')
    g.move(g.eventFor('A').id, '2026-03-25T09:00:00Z')
    await create({ title: 'C' })
    expect(await connect()).toBe('connected')
    expect(g.calendars.size).toBe(1)
    expect(g.calendar.id).toBe(cal)
    expect(g.live().map((e) => e.summary).sort()).toEqual(['A', 'B', 'C'])
    expect((await topic(a.id)).schedule.nextReviewAt).toBe('2026-03-25T09:00:00.000Z')
  })
  it('reports a deleted calendar and makes a new one on request', async () => {
    await connect(); await create({ title: 'A' })
    g.calendars.clear()
    await sync()
    expect((await google()).status).toBe('calendar_missing')
    expect((await s.call('POST', '/api/google/calendar')).status).toBe(204)
    await s.settle()
    expect(g.live().map((e) => e.summary)).toEqual(['A'])
  })
})
