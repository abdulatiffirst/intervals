import { describe, expect, it } from 'vitest'
import { buildLoad, placeAfterReview, placeNewTopic, planMaintenance, type ScheduledItem, type SchedulingSettings } from '../../shared/scheduling.ts'
import { localDay, localTime } from '../../shared/time.ts'

const s: SchedulingSettings = { timezone: 'Asia/Dushanbe', defaultReviewTime: '09:00', reviewWindowStart: '09:00', reviewWindowEnd: '21:00', maxReviewsPerDay: 2, autoReschedule: true }
const now = new Date('2026-03-02T08:00:30Z') // 13:00 in Dushanbe
const item = (topicId: string, iso: string, isManual = false): ScheduledItem => ({ topicId, nextReviewAt: new Date(iso), isManual })
const apply = (items: ScheduledItem[], moves: { topicId: string; nextReviewAt: Date }[]) =>
  items.map((i) => ({ ...i, nextReviewAt: moves.find((m) => m.topicId === i.topicId)?.nextReviewAt ?? i.nextReviewAt }))
const perDay = (items: ScheduledItem[]) => buildLoad(items, 0, now, s.timezone)

describe('placing', () => {
  it('schedules a new topic immediately while today has room', () => {
    expect(placeNewTopic(now, new Map(), s).toISOString()).toBe('2026-03-02T08:00:00.000Z')
  })
  it('does not schedule a new topic before the review window opens', () => {
    const early = new Date('2026-03-02T01:00:00Z') // 06:00 in Dushanbe
    expect(placeNewTopic(early, new Map(), s).toISOString()).toBe('2026-03-02T04:00:00.000Z')
  })
  it('moves a new topic to the next day after the review window ends', () => {
    const late = new Date('2026-03-02T17:00:00Z') // 22:00 in Dushanbe
    expect(placeNewTopic(late, new Map(), s).toISOString()).toBe('2026-03-03T04:00:00.000Z')
  })
  it('uses the first free day at the default time once today is full', () => {
    const load = new Map([['2026-03-02', 2], ['2026-03-03', 2], ['2026-03-04', 1]])
    const at = placeNewTopic(now, load, s)
    expect([localDay(at, s.timezone), localTime(at, s.timezone)]).toEqual(['2026-03-04', '09:00'])
  })
  it('counts reviews already completed today', () => {
    const load = buildLoad([item('a', '2026-03-02T04:00:00Z')], 1, now, s.timezone)
    expect(localDay(placeNewTopic(now, load, s), s.timezone)).toBe('2026-03-03')
  })
  it('places a review on its FSRS day or the next free one, never earlier than today', () => {
    expect(localDay(placeAfterReview(now, 5, now, new Map(), s), s.timezone)).toBe('2026-03-07')
    expect(localDay(placeAfterReview(now, 5, now, new Map([['2026-03-07', 2]]), s), s.timezone)).toBe('2026-03-08')
    expect(localDay(placeAfterReview(new Date('2026-02-01T08:00:00Z'), 5, now, new Map(), s), s.timezone)).toBe('2026-03-02')
  })
})

describe('maintenance', () => {
  it('spreads missed reviews over free days, oldest first', () => {
    const items = [item('c', '2026-02-28T04:00:00Z'), item('a', '2026-02-20T04:00:00Z'), item('b', '2026-02-25T04:00:00Z'), item('x', '2026-03-02T12:00:00Z')]
    const moves = planMaintenance(items, 0, now, s)
    expect(moves.map((m) => [m.topicId, localDay(m.nextReviewAt, s.timezone)])).toEqual([['a', '2026-03-02'], ['b', '2026-03-03'], ['c', '2026-03-03']])
  })
  it('changes nothing when run again', () => {
    const items = Array.from({ length: 9 }, (_, i) => item(`t${i}`, `2026-02-1${i}T04:00:00Z`))
    const once = apply(items, planMaintenance(items, 0, now, s))
    expect(planMaintenance(once, 0, now, s)).toEqual([])
    expect([...perDay(once).values()].every((n) => n <= 2)).toBe(true)
  })
  it('leaves missed reviews alone when automatic rescheduling is off', () => {
    expect(planMaintenance([item('a', '2026-02-20T04:00:00Z')], 0, now, { ...s, autoReschedule: false })).toEqual([])
  })
  it('empties overfull days, keeping hand-picked dates in place', () => {
    const items = [item('a', '2026-03-05T04:00:00Z'), item('b', '2026-03-05T05:00:00Z'), item('m', '2026-03-05T15:00:00Z', true)]
    expect(planMaintenance(items, 0, now, s)).toEqual([{ topicId: 'b', nextReviewAt: new Date('2026-03-06T05:00:00Z'), source: 'capacity' }])
  })
  it('keeps the chosen time of a missed hand-picked review', () => {
    const [move] = planMaintenance([item('m', '2026-03-01T13:30:00Z', true)], 0, now, s)
    expect([localDay(move!.nextReviewAt, s.timezone), localTime(move!.nextReviewAt, s.timezone)]).toEqual(['2026-03-02', '18:30'])
  })
  it('does not push out today’s reviews because of extra completed ones', () => {
    expect(planMaintenance([item('a', '2026-03-02T12:00:00Z'), item('b', '2026-03-02T13:00:00Z')], 5, now, s)).toEqual([])
  })
  it('never exceeds the maximum for random inputs', () => {
    let seed = 7
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    for (let run = 0; run < 150; run++) {
      const items = Array.from({ length: rnd(40) }, (_, i) => item(`t${i}`, new Date(now.getTime() + (rnd(40) - 20) * 21_600_000).toISOString(), rnd(3) === 0))
      const conf = { ...s, maxReviewsPerDay: 1 + rnd(4) }
      const after = apply(items, planMaintenance(items, 0, now, conf))
      const load = perDay(after)
      for (const [day, n] of load) { expect(day >= '2026-03-02').toBe(true); expect(n).toBeLessThanOrEqual(conf.maxReviewsPerDay) }
      expect(planMaintenance(after, 0, now, conf)).toEqual([])
    }
  })
})
