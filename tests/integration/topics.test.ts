import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { review, setup, type Setup } from '../helpers.ts'

let s: Setup
beforeAll(async () => { s = await setup() })
afterAll(() => s.close())
beforeEach(async () => {
  await s.db.raw.exec(`delete from intervals.topics; delete from intervals.categories; delete from intervals.tags;
    update intervals.settings set max_reviews_per_day = 10, timezone = 'UTC', default_review_time = '09:00', desired_retention = 0.9, auto_reschedule = true, default_review_duration = 20`)
  s.time.set('2026-03-02T08:00:00Z')
})
const create = async (body: object) => (await s.call('POST', '/api/topics', body)).body
const day = (t: { schedule: { nextReviewAt: string } }) => t.schedule.nextReviewAt.slice(0, 10)

describe('topics', () => {
  it('creates, reads, edits and deletes a topic with a category, tags and ordered notes', async () => {
    const cat = (await s.call('POST', '/api/categories', { name: 'Science', color: '#3498db' })).body
    const made = await s.call('POST', '/api/topics', { title: ' Photosynthesis ', importance: 4, categoryId: cat.id, tags: ['bio', 'Plants', 'BIO'], notes: ['one', 'two', 'three'], description: 'd' })
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({
      title: 'Photosynthesis', importance: 4, reviewDurationMinutes: 20, category: { name: 'Science', color: '#3498DB' },
      schedule: { nextReviewAt: '2026-03-02T08:00:00.000Z', isManual: false, source: 'initial' }, memory: { reps: 0, state: 'new' }, calendar: { status: 'off' },
    })
    expect(made.body.tags.map((t: any) => t.name)).toEqual(['BIO', 'Plants'])
    expect(made.body.notes.map((n: any) => n.content)).toEqual(['one', 'two', 'three'])

    const edited = (await s.call('PATCH', `/api/topics/${made.body.id}`, { notes: ['three', 'one', 'new'], tags: ['plants'], categoryId: null, expectedVersion: 1 })).body
    expect(edited.notes.map((n: any) => n.content)).toEqual(['three', 'one', 'new'])
    expect(edited.tags.map((t: any) => t.name)).toEqual(['Plants'])
    expect(edited).toMatchObject({ category: null, title: 'Photosynthesis', version: 2 })

    expect((await s.call('PATCH', `/api/topics/${made.body.id}`, { title: 'x', expectedVersion: 1 })).body.error.code).toBe('version_conflict')
    expect((await s.call('DELETE', `/api/topics/${made.body.id}`)).status).toBe(204)
    expect((await s.call('GET', `/api/topics/${made.body.id}`)).status).toBe(404)
  })
  it('is idempotent when the client chooses the id', async () => {
    const id = randomUUID()
    await create({ id, title: 'A' })
    expect((await create({ id, title: 'A' })).id).toBe(id)
    expect((await s.call('GET', '/api/topics')).body).toHaveLength(1)
  })
  it.each([{ title: '' }, { title: 'a', importance: 6 }, { title: 'a', importance: 1.5 }, { title: 'a', notes: ['  '] }, { title: 'a', reviewDurationMinutes: 0 }, { title: 'a', unknown: 1 }, { title: 'a', nextReviewAt: 'tomorrow' }])('rejects %j', async (body) => {
    expect((await s.call('POST', '/api/topics', body)).status).toBe(422)
  })
  it('uses the default duration for new topics only', async () => {
    const old = await create({ title: 'old' })
    await s.call('PATCH', '/api/settings', { defaultReviewDuration: 45 })
    expect((await create({ title: 'new' })).reviewDurationMinutes).toBe(45)
    expect((await s.call('GET', `/api/topics/${old.id}`)).body.reviewDurationMinutes).toBe(20)
  })
  it('archives and restores without losing anything', async () => {
    const t = await create({ title: 'A', notes: ['n'] })
    await s.call('POST', '/api/reviews', review(t.id, 3))
    expect((await s.call('PUT', `/api/topics/${t.id}/archived`, { archived: true })).body.archivedAt).not.toBeNull()
    expect((await s.call('POST', '/api/reviews', review(t.id, 3))).body.error.code).toBe('archived')
    s.time.plusDays(60)
    const back = (await s.call('PUT', `/api/topics/${t.id}/archived`, { archived: false })).body
    expect(back).toMatchObject({ archivedAt: null, memory: { reps: 1 } })
    expect(day(back)).toBe('2026-05-01')
  })
})

describe('categories and tags', () => {
  it('keeps topics when their category or tag is deleted', async () => {
    const cat = (await s.call('POST', '/api/categories', { name: 'C', color: '#112233' })).body
    const t = await create({ title: 'A', categoryId: cat.id, tags: ['x'] })
    expect((await s.call('POST', '/api/categories', { name: ' c ', color: '#112233' })).body.error.code).toBe('name_taken')
    expect((await s.call('POST', '/api/categories', { name: 'D', color: 'red' })).status).toBe(422)
    expect((await s.call('PUT', `/api/tags/${t.tags[0].id}`, { name: 'y' })).body).toMatchObject({ name: 'y', topicCount: 1 })
    await s.call('DELETE', `/api/categories/${cat.id}`)
    await s.call('DELETE', `/api/tags/${t.tags[0].id}`)
    expect((await s.call('GET', `/api/topics/${t.id}`)).body).toMatchObject({ category: null, tags: [] })
  })
})

describe('scheduling', () => {
  it('never puts more than the maximum on a day, whichever way topics arrive', async () => {
    await s.call('PATCH', '/api/settings', { maxReviewsPerDay: 2 })
    const made = await Promise.all(Array.from({ length: 7 }, (_, i) => create({ title: `t${i}` })))
    const counts = Object.groupBy(made, day)
    expect(Object.fromEntries(Object.entries(counts).map(([d, l]) => [d, l!.length]))).toEqual({ '2026-03-02': 2, '2026-03-03': 2, '2026-03-04': 2, '2026-03-05': 1 })
  })
  it('refuses a full day with a suggestion, or uses the next free one on request', async () => {
    await s.call('PATCH', '/api/settings', { maxReviewsPerDay: 1 })
    await create({ title: 'a', nextReviewAt: '2026-03-10T10:00:00Z' })
    const b = await create({ title: 'b' })
    const refused = await s.call('PUT', `/api/topics/${b.id}/schedule`, { nextReviewAt: '2026-03-10T15:00:00Z' })
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'day_full', details: { suggestion: '2026-03-11T15:00:00.000Z' } } } })
    const moved = (await s.call('PUT', `/api/topics/${b.id}/schedule`, { nextReviewAt: '2026-03-10T15:00:00Z', onFull: 'next' })).body
    expect(moved.schedule).toEqual({ nextReviewAt: '2026-03-11T15:00:00.000Z', isManual: true, source: 'manual' })
    expect((await s.call('PUT', `/api/topics/${b.id}/schedule`, { nextReviewAt: '2026-03-01T15:00:00Z' })).body.error.code).toBe('past_date')
  })
  it('moves missed reviews on, keeps manual dates manual, and leaves memory alone', async () => {
    const a = await create({ title: 'a' })
    await s.call('POST', '/api/reviews', review(a.id, 3))
    const manual = (await s.call('PUT', `/api/topics/${a.id}/schedule`, { nextReviewAt: '2026-03-04T17:30:00Z' })).body
    s.time.set('2026-03-06T07:00:00Z')
    const after = (await s.call('GET', `/api/topics/${a.id}`)).body
    expect(after.schedule).toEqual({ nextReviewAt: '2026-03-06T17:30:00.000Z', isManual: true, source: 'missed' })
    expect(after.memory).toEqual(manual.memory)
    expect((await s.call('GET', `/api/topics/${a.id}`)).body.schedule).toEqual(after.schedule)
    const done = (await s.call('POST', '/api/reviews', review(a.id, 3))).body
    expect(done.topic.schedule).toMatchObject({ isManual: false, source: 'fsrs' })
  })
  it('re-spreads days when the maximum is lowered', async () => {
    for (let i = 0; i < 5; i++) await create({ title: `t${i}` })
    await s.call('PATCH', '/api/settings', { maxReviewsPerDay: 2 })
    const days = (await s.call('GET', '/api/topics')).body.map(day)
    expect(days).toEqual(['2026-03-02', '2026-03-02', '2026-03-03', '2026-03-03', '2026-03-04'])
  })
  it('keeps the wall-clock time when the timezone changes', async () => {
    const a = await create({ title: 'a', nextReviewAt: '2026-03-10T09:00:00Z' })
    const settings = (await s.call('PATCH', '/api/settings', { timezone: 'Asia/Dushanbe' })).body
    expect(settings).toMatchObject({ timezone: 'Asia/Dushanbe', timezoneConfirmed: true })
    expect((await s.call('GET', `/api/topics/${a.id}`)).body.schedule.nextReviewAt).toBe('2026-03-10T04:00:00.000Z')
    expect((await s.call('PATCH', '/api/settings', { timezone: 'Nowhere/City' })).status).toBe(422)
  })
})

describe('reviews', () => {
  it.each([1, 2, 3, 4])('records grade %i: memory, history and schedule together', async (grade) => {
    const t = await create({ title: 'a' })
    const preview = (await s.call('GET', `/api/topics/${t.id}/preview`)).body
    const r = await s.call('POST', '/api/reviews', review(t.id, grade, { timeSpentSeconds: 90 }))
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ duplicate: false, review: { grade, timeSpentSeconds: 90, scheduledFor: '2026-03-02T08:00:00.000Z', stabilityBefore: 0 }, topic: { memory: { reps: 1 } } })
    expect((Date.parse(day(r.body.topic)) - Date.parse('2026-03-02')) / 86_400_000).toBe(preview[grade])
    expect(r.body.topic.schedule.nextReviewAt).toMatch(/T09:00:00/)
    const [row] = (await s.db.raw.query<any>('select * from intervals.fsrs_states where topic_id = $1', [t.id])).rows
    expect(row.card).toMatchObject({ stability: row.stability, stabilityFast: row.stability_fast, reps: 1 })
  })
  it('accepts only the four grades', async () => {
    const t = await create({ title: 'a' })
    for (const g of [0, 5, 2.5, '3', null]) expect((await s.call('POST', '/api/reviews', { ...review(t.id, 3), grade: g })).status).toBe(422)
  })
  it('stores a repeated submission once, even when both arrive together', async () => {
    const t = await create({ title: 'a' })
    const body = review(t.id, 3, { expectedReps: 0 })
    const results = await Promise.all([1, 2, 3].map(() => s.call('POST', '/api/reviews', body)))
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201])
    expect(new Set(results.map((r) => r.body.review.id)).size).toBe(1)
    expect((await s.call('GET', `/api/reviews?topicId=${t.id}`)).body).toHaveLength(1)
    expect((await s.call('POST', '/api/reviews', { ...body, grade: 1 })).body.error.code).toBe('operation_reused')
  })
  it('refuses a second device that has not seen the first review', async () => {
    const t = await create({ title: 'a' })
    await s.call('POST', '/api/reviews', review(t.id, 3, { expectedReps: 0 }))
    expect((await s.call('POST', '/api/reviews', review(t.id, 3, { expectedReps: 0 }))).body.error.code).toBe('already_reviewed')
  })
  it('uses the real time of a review that was queued offline', async () => {
    const t = await create({ title: 'a' })
    s.time.set('2026-03-05T10:00:00Z')
    const r = (await s.call('POST', '/api/reviews', review(t.id, 3, { reviewedAt: '2026-03-03T10:00:00Z', offline: true }))).body
    expect(r.review).toMatchObject({ reviewedAt: '2026-03-03T10:00:00.000Z', source: 'offline' })
    expect(day(r.topic)).toBe('2026-03-08')
  })
  it('does not refuse a review because the clock of the device runs ahead', async () => {
    const t = await create({ title: 'a' })
    const r = await s.call('POST', '/api/reviews', review(t.id, 3, { reviewedAt: '2027-01-01T00:00:00Z' }))
    expect([r.status, r.body.review.reviewedAt]).toEqual([201, '2026-03-02T08:00:00.000Z'])
  })
  it('puts the next review on the next free day when the FSRS day is full', async () => {
    await s.call('PATCH', '/api/settings', { maxReviewsPerDay: 1 })
    const a = await create({ title: 'a' })
    await create({ title: 'b', nextReviewAt: '2026-03-07T10:00:00Z' })
    expect(day((await s.call('POST', '/api/reviews', review(a.id, 3))).body.topic)).toBe('2026-03-08')
  })
  it('changes neither memory nor history when desired retention changes', async () => {
    const t = await create({ title: 'a' })
    await s.call('POST', '/api/reviews', review(t.id, 3))
    const before = [(await s.call('GET', `/api/topics/${t.id}`)).body.memory, (await s.call('GET', '/api/reviews')).body]
    await s.call('PATCH', '/api/settings', { desiredRetention: 0.8 })
    expect([(await s.call('GET', `/api/topics/${t.id}`)).body.memory, (await s.call('GET', '/api/reviews')).body]).toEqual(before)
  })
  it('rebuilds memory from history after a correction', async () => {
    const run = async (grades: number[]) => {
      s.time.set('2026-03-02T08:00:00Z')
      const t = await create({ title: 'x' })
      const ids: string[] = []
      for (const g of grades) { ids.push((await s.call('POST', '/api/reviews', review(t.id, g))).body.review.id); s.time.plusDays(5) }
      return { id: t.id, ids }
    }
    const wanted = await run([3, 1, 3])
    const wrong = await run([3, 4, 3])
    const fixed = (await s.call('PATCH', `/api/reviews/${wrong.ids[1]}`, { grade: 1 })).body
    const target = (await s.call('GET', `/api/topics/${wanted.id}`)).body
    expect(fixed.memory).toEqual(target.memory)
    let t = fixed
    for (const id of wrong.ids) t = (await s.call('DELETE', `/api/reviews/${id}`)).body
    expect(t.memory).toMatchObject({ reps: 0, state: 'new', lastReviewAt: null })
  })
  it('importance and duration do not change FSRS results', async () => {
    const a = await create({ title: 'a', importance: 1, reviewDurationMinutes: 5 })
    const b = await create({ title: 'b', importance: 5, reviewDurationMinutes: 120 })
    const [x, y] = [(await s.call('POST', '/api/reviews', review(a.id, 3))).body, (await s.call('POST', '/api/reviews', review(b.id, 3))).body]
    expect(x.topic.memory).toEqual(y.topic.memory)
  })
})

describe('statistics', () => {
  it('counts what is in the database', async () => {
    const empty = (await s.call('GET', '/api/stats?range=all')).body
    expect(empty).toMatchObject({ completedReviews: 0, estimatedRetention: null, observedRetention: null })
    const t = await create({ title: 'a' })
    for (const g of [3, 1, 3]) { await s.call('POST', '/api/reviews', review(t.id, g, g === 1 ? {} : { timeSpentSeconds: 60 })); s.time.plusDays(4) }
    const st = (await s.call('GET', '/api/stats?range=all')).body
    expect(st).toMatchObject({ completedReviews: 3, timeSpentSeconds: 120, timedReviews: 2, grades: { 1: 1, 2: 0, 3: 2, 4: 0 }, observedReviews: 2, observedRetention: 0.5 })
    expect(st.estimatedRetention).toBeGreaterThan(0.5)
    expect(st.activity.reduce((n: number, a: any) => n + a.count, 0)).toBe(3)
    const week = (await s.call('GET', '/api/stats?range=7')).body
    expect(week.activity).toHaveLength(7)
    expect(week.completedReviews).toBe(1)
  })
})
