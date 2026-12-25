/**
 * The scheduling engine: pure, deterministic functions.
 * It decides on which day a topic lands. It never sees or touches FSRS memory.
 */
import { addDays, localDay, localTime, zonedToUtc } from './time.ts'

export interface SchedulingSettings {
  timezone: string
  defaultReviewTime: string
  reviewWindowStart: string
  reviewWindowEnd: string
  maxReviewsPerDay: number
  autoReschedule: boolean
}

export interface ScheduledItem {
  topicId: string
  nextReviewAt: Date
  isManual: boolean
}

export interface Move {
  topicId: string
  nextReviewAt: Date
  source: 'missed' | 'capacity'
}

/** Number of reviews each day already carries. */
export type DayLoad = Map<string, number>

/**
 * Load used when placing something new: active schedules, plus the reviews
 * already completed today (they used up part of today's limit).
 */
export function buildLoad(items: readonly ScheduledItem[], completedToday: number, now: Date, timezone: string): DayLoad {
  const load: DayLoad = new Map()
  for (const item of items) {
    const day = localDay(item.nextReviewAt, timezone)
    load.set(day, (load.get(day) ?? 0) + 1)
  }
  const today = localDay(now, timezone)
  if (completedToday > 0) load.set(today, (load.get(today) ?? 0) + completedToday)
  return load
}

/** Keep automatically generated review times inside the configured daily window. */
export function automaticReviewTime(s: SchedulingSettings): string {
  if (s.defaultReviewTime < s.reviewWindowStart) return s.reviewWindowStart
  if (s.defaultReviewTime > s.reviewWindowEnd) return s.reviewWindowEnd
  return s.defaultReviewTime
}

/** Schedules use whole minutes: calendars do not keep seconds. */
export const wholeMinute = (at: Date) => new Date(Math.floor(at.getTime() / 60_000) * 60_000)

/** First day on or after `from` that still has room. */
export function firstFreeDay(from: string, load: DayLoad, max: number): string {
  let day = from
  while ((load.get(day) ?? 0) >= max) day = addDays(day, 1)
  return day
}

/** A brand-new topic: due right now if today has room, otherwise the earliest free day at the default time. */
export function placeNewTopic(now: Date, load: DayLoad, s: SchedulingSettings): Date {
  const today = localDay(now, s.timezone)
  const day = firstFreeDay(today, load, s.maxReviewsPerDay)
  if (day !== today) return zonedToUtc(day, automaticReviewTime(s), s.timezone)
  const currentTime = localTime(now, s.timezone)
  if (currentTime < s.reviewWindowStart) return zonedToUtc(today, s.reviewWindowStart, s.timezone)
  if (currentTime > s.reviewWindowEnd) return zonedToUtc(addDays(today, 1), automaticReviewTime(s), s.timezone)
  return wholeMinute(now)
}

/** After a review: the FSRS day, or the next free day after it. */
export function placeAfterReview(reviewedAt: Date, intervalDays: number, now: Date, load: DayLoad, s: SchedulingSettings): Date {
  const today = localDay(now, s.timezone)
  const ideal = addDays(localDay(reviewedAt, s.timezone), intervalDays)
  // An offline review can arrive after its own next date has passed.
  const from = ideal < today ? today : ideal
  return zonedToUtc(firstFreeDay(from, load, s.maxReviewsPerDay), automaticReviewTime(s), s.timezone)
}

/** Keep the requested wall-clock time and move to the first free day on or after `from`. */
export function placeOnOrAfter(from: string, time: string, load: DayLoad, s: SchedulingSettings): Date {
  return zonedToUtc(firstFreeDay(from, load, s.maxReviewsPerDay), time, s.timezone)
}

/**
 * Work out which topics have to move, and where.
 *
 * 1. A day that holds more than the maximum gives up its excess: dates chosen
 *    by hand stay first, then the earliest times.
 * 2. Reviews missed on an earlier day are spread, oldest first, over the first
 *    days with room, starting today.
 *
 * Nothing else ever moves, so running it twice changes nothing the second time.
 */
export function planMaintenance(items: readonly ScheduledItem[], completedToday: number, now: Date, s: SchedulingSettings): Move[] {
  const { timezone, maxReviewsPerDay: max } = s
  const today = localDay(now, timezone)
  const byDay = new Map<string, ScheduledItem[]>()
  const missed: ScheduledItem[] = []

  for (const item of items) {
    const day = localDay(item.nextReviewAt, timezone)
    if (day < today) missed.push(item)
    else byDay.set(day, [...(byDay.get(day) ?? []), item])
  }

  const order = (a: ScheduledItem, b: ScheduledItem) =>
    a.nextReviewAt.getTime() - b.nextReviewAt.getTime() || a.topicId.localeCompare(b.topicId)

  const load: DayLoad = new Map()
  const evicted: { item: ScheduledItem; day: string }[] = []
  for (const day of [...byDay.keys()].sort()) {
    const ranked = byDay.get(day)!.sort((a, b) => Number(b.isManual) - Number(a.isManual) || order(a, b))
    load.set(day, Math.min(ranked.length, max))
    for (const item of ranked.slice(max)) evicted.push({ item, day })
  }
  load.set(today, (load.get(today) ?? 0) + completedToday)

  const moves: Move[] = []
  const place = (item: ScheduledItem, from: string, time: string, source: Move['source']) => {
    const day = firstFreeDay(from, load, max)
    load.set(day, (load.get(day) ?? 0) + 1)
    const scheduledTime = item.isManual || (time >= s.reviewWindowStart && time <= s.reviewWindowEnd)
      ? time
      : time < s.reviewWindowStart ? s.reviewWindowStart : s.reviewWindowEnd
    moves.push({ topicId: item.topicId, nextReviewAt: zonedToUtc(day, scheduledTime, timezone), source })
  }

  if (s.autoReschedule) {
    for (const item of missed.sort(order)) {
      place(item, today, item.isManual ? localTime(item.nextReviewAt, timezone) : s.defaultReviewTime, 'missed')
    }
  }
  for (const { item, day } of evicted) {
    place(item, addDays(day, 1), localTime(item.nextReviewAt, timezone), 'capacity')
  }
  return moves
}
