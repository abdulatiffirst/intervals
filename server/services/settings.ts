import type { Settings } from '../../shared/types.ts'
import type { SettingsUpdate } from '../../shared/schemas.ts'
import type { SchedulingSettings } from '../../shared/scheduling.ts'
import type { FsrsParams } from '../../shared/fsrs.ts'
import { localDay, localTime, zonedToUtc } from '../../shared/time.ts'
import { lockSchedule, type Sql } from '../db/database.ts'
import { runMaintenance } from './schedule.ts'
import type { Ctx } from './context.ts'
import { AppError } from '../errors.ts'

export async function readSettings(sql: Sql): Promise<Settings> {
  const [row] = await sql.query<Settings>(`
    select default_review_duration as "defaultReviewDuration", max_reviews_per_day as "maxReviewsPerDay",
           desired_retention as "desiredRetention", maximum_interval_days as "maximumIntervalDays",
           default_review_time as "defaultReviewTime", review_window_start as "reviewWindowStart",
           review_window_end as "reviewWindowEnd", timezone, timezone_confirmed as "timezoneConfirmed",
           auto_reschedule as "autoReschedule", theme, language
    from settings`)
  if (!row) throw new Error('The settings row is missing. Run the database migrations.')
  return row
}

export const schedulingOf = (s: Settings): SchedulingSettings => ({
  timezone: s.timezone, defaultReviewTime: s.defaultReviewTime,
  reviewWindowStart: s.reviewWindowStart, reviewWindowEnd: s.reviewWindowEnd,
  maxReviewsPerDay: s.maxReviewsPerDay, autoReschedule: s.autoReschedule,
})
export const fsrsOf = (s: Settings): FsrsParams => ({ desiredRetention: s.desiredRetention, maximumInterval: s.maximumIntervalDays })

const COLUMNS: Record<keyof SettingsUpdate, string> = {
  defaultReviewDuration: 'default_review_duration',
  maxReviewsPerDay: 'max_reviews_per_day',
  desiredRetention: 'desired_retention',
  maximumIntervalDays: 'maximum_interval_days',
  defaultReviewTime: 'default_review_time',
  reviewWindowStart: 'review_window_start',
  reviewWindowEnd: 'review_window_end',
  timezone: 'timezone',
  autoReschedule: 'auto_reschedule',
  theme: 'theme',
  language: 'language',
}

export function getSettings(ctx: Ctx): Promise<Settings> {
  return ctx.db.asUser(ctx.userId, readSettings)
}

export function updateSettings(ctx: Ctx, patch: SettingsUpdate): Promise<Settings> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    await lockSchedule(sql)
    const before = await readSettings(sql)
    const entries = (Object.keys(COLUMNS) as (keyof SettingsUpdate)[]).filter((k) => patch[k] !== undefined)
    const nextStart = patch.reviewWindowStart ?? before.reviewWindowStart
    const nextEnd = patch.reviewWindowEnd ?? before.reviewWindowEnd
    if (nextStart >= nextEnd) throw new AppError(422, 'invalid_review_window', 'The review window start must be earlier than its end.')
    if (entries.length > 0) {
      const sets = entries.map((k, i) => `${COLUMNS[k]} = $${i + 1}`)
      if (patch.timezone !== undefined) sets.push('timezone_confirmed = true')
      await sql.query(`update settings set ${sets.join(', ')}`, entries.map((k) => patch[k]))
    }
    const after = await readSettings(sql)

    // 09:00 stays 09:00: planned reviews keep their wall-clock time in the new timezone.
    if (after.timezone !== before.timezone) {
      const rows = await sql.query<{ topic_id: string; next_review_at: Date }>('select topic_id, next_review_at from review_schedules')
      for (const row of rows) {
        const moved = zonedToUtc(localDay(row.next_review_at, before.timezone), localTime(row.next_review_at, before.timezone), after.timezone)
        await sql.query('update review_schedules set next_review_at = $2::timestamptz where topic_id = $1::uuid', [row.topic_id, moved.toISOString()])
      }
    }
    if (after.reviewWindowStart !== before.reviewWindowStart || after.reviewWindowEnd !== before.reviewWindowEnd) {
      // Adjust only automatically generated schedules; manually chosen dates remain intact.
      const rows = await sql.query<{ topic_id: string; next_review_at: Date }>(
        `select topic_id, next_review_at from review_schedules
         where not is_manual and (to_char(next_review_at at time zone $1, 'HH24:MI') < $2
                               or to_char(next_review_at at time zone $1, 'HH24:MI') > $3)`,
        [after.timezone, after.reviewWindowStart, after.reviewWindowEnd])
      for (const row of rows) {
        const day = localDay(row.next_review_at, after.timezone)
        const clock = localTime(row.next_review_at, after.timezone)
        const bounded = clock < after.reviewWindowStart ? after.reviewWindowStart : after.reviewWindowEnd
        const moved = zonedToUtc(day, bounded, after.timezone)
        await sql.query('update review_schedules set next_review_at = $2::timestamptz where topic_id = $1::uuid', [row.topic_id, moved.toISOString()])
      }
    }
    await runMaintenance(sql, after, ctx.now())
    return after
  })
}
