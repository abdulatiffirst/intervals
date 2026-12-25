/** Reads and writes schedules. The decisions themselves are in shared/scheduling.ts. */
import type { ScheduleSource, Settings } from '../../shared/types.ts'
import { buildLoad, placeOnOrAfter, planMaintenance, wholeMinute, type DayLoad, type ScheduledItem } from '../../shared/scheduling.ts'
import { addDays, localDay, localTime, zonedToUtc } from '../../shared/time.ts'
import { lockSchedule, type Sql } from '../db/database.ts'
import { AppError, notFound } from '../errors.ts'
import { readSettings, schedulingOf } from './settings.ts'
import type { Ctx } from './context.ts'

export async function readItems(sql: Sql, exceptTopicId?: string): Promise<ScheduledItem[]> {
  const rows = await sql.query<{ topic_id: string; next_review_at: Date; is_manual: boolean }>(
    `select s.topic_id, s.next_review_at, s.is_manual
     from review_schedules s join topics t on t.id = s.topic_id
     where t.archived_at is null and ($1::uuid is null or t.id <> $1::uuid)`, [exceptTopicId ?? null])
  return rows.map((r) => ({ topicId: r.topic_id, nextReviewAt: r.next_review_at, isManual: r.is_manual }))
}

export async function completedToday(sql: Sql, now: Date, timezone: string): Promise<number> {
  const today = localDay(now, timezone)
  const [row] = await sql.query<{ n: number }>(
    'select count(*)::int as n from review_logs where reviewed_at >= $1::timestamptz and reviewed_at < $2::timestamptz',
    [zonedToUtc(today, '00:00', timezone).toISOString(), zonedToUtc(addDays(today, 1), '00:00', timezone).toISOString()])
  return row!.n
}

export async function readLoad(sql: Sql, settings: Settings, now: Date, exceptTopicId?: string): Promise<DayLoad> {
  return buildLoad(await readItems(sql, exceptTopicId), await completedToday(sql, now, settings.timezone), now, settings.timezone)
}

export async function writeSchedule(sql: Sql, topicId: string, at: Date, source: ScheduleSource, isManual: boolean): Promise<void> {
  await sql.query(
    `insert into review_schedules (topic_id, next_review_at, source, is_manual) values ($1::uuid, $2::timestamptz, $3, $4)
     on conflict (topic_id) do update set next_review_at = excluded.next_review_at, source = excluded.source, is_manual = excluded.is_manual`,
    [topicId, at.toISOString(), source, isManual])
}

/** Moves missed reviews and overflow. Safe to call as often as you like. */
export async function runMaintenance(sql: Sql, settings: Settings, now: Date): Promise<number> {
  const s = schedulingOf(settings)
  const plan = async () => planMaintenance(await readItems(sql), await completedToday(sql, now, s.timezone), now, s)
  if ((await plan()).length === 0) return 0
  await lockSchedule(sql)
  const moves = await plan() // again, now that nobody else can change the schedule
  for (const move of moves) {
    // is_manual is left alone: a date you picked stays marked as yours until the next review.
    await sql.query('update review_schedules set next_review_at = $2::timestamptz, source = $3 where topic_id = $1::uuid',
      [move.topicId, move.nextReviewAt.toISOString(), move.source])
  }
  return moves.length
}

export function maintain(ctx: Ctx): Promise<number> {
  return ctx.db.asUser(ctx.userId, async (sql) => runMaintenance(sql, await readSettings(sql), ctx.now()))
}

/**
 * Check a date that was asked for explicitly.
 * A full day is refused with the next free date, or resolved to it when `onFull` is "next".
 */
export function resolveRequested(requested: Date, onFull: 'error' | 'next', load: DayLoad, settings: Settings, now: Date, current?: Date): Date {
  const { timezone, maxReviewsPerDay } = settings
  const day = localDay(requested, timezone)
  const today = localDay(now, timezone)
  if (day < today) {
    if (onFull === 'error') throw new AppError(422, 'past_date', 'The next review cannot be on a day that has already passed.')
    return placeOnOrAfter(today, localTime(requested, timezone), load, schedulingOf(settings))
  }
  const staysOnItsDay = current !== undefined && localDay(current, timezone) === day
  if (staysOnItsDay || (load.get(day) ?? 0) < maxReviewsPerDay) return wholeMinute(requested)
  const suggestion = placeOnOrAfter(day, localTime(requested, timezone), load, schedulingOf(settings))
  if (onFull === 'next') return suggestion
  throw new AppError(409, 'day_full', `${day} already has the maximum of ${maxReviewsPerDay} reviews.`,
    { day, max: maxReviewsPerDay, suggestion: suggestion.toISOString() })
}

/** A date change made by hand, in the app, by an assistant or in Google Calendar. FSRS memory is never touched. */
export async function reschedule(
  sql: Sql, settings: Settings, now: Date, topicId: string, requested: Date,
  onFull: 'error' | 'next', source: 'manual' | 'google' | 'mcp',
): Promise<Date> {
  await lockSchedule(sql)
  const [row] = await sql.query<{ next_review_at: Date; archived: boolean }>(
    `select s.next_review_at, t.archived_at is not null as archived
     from review_schedules s join topics t on t.id = s.topic_id where t.id = $1::uuid`, [topicId])
  if (!row) throw notFound('Topic')
  if (row.archived) throw new AppError(409, 'archived', 'This topic is archived. Restore it before scheduling a review.')
  const load = await readLoad(sql, settings, now, topicId)
  const at = resolveRequested(requested, onFull, load, settings, now, row.next_review_at)
  await writeSchedule(sql, topicId, at, source, true)
  return at
}

/** The event was deleted in Google: move the topic to another free day after the one it had. */
export async function moveToAnotherDay(sql: Sql, settings: Settings, now: Date, topicId: string): Promise<Date> {
  await lockSchedule(sql)
  const [row] = await sql.query<{ next_review_at: Date; is_manual: boolean }>(
    'select next_review_at, is_manual from review_schedules where topic_id = $1::uuid', [topicId])
  if (!row) throw notFound('Topic')
  const { timezone } = settings
  const today = localDay(now, timezone)
  const current = localDay(row.next_review_at, timezone)
  const from = addDays(current < today ? today : current, 1)
  const load = await readLoad(sql, settings, now, topicId)
  const at = placeOnOrAfter(from, localTime(row.next_review_at, timezone), load, schedulingOf(settings))
  await writeSchedule(sql, topicId, at, 'event_deleted', row.is_manual)
  return at
}
