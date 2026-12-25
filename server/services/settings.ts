import type { Settings } from '../../shared/types.ts'
import type { SettingsUpdate } from '../../shared/schemas.ts'
import type { SchedulingSettings } from '../../shared/scheduling.ts'
import type { FsrsParams } from '../../shared/fsrs.ts'
import { localDay, localTime, zonedToUtc } from '../../shared/time.ts'
import { lockSchedule, type Sql } from '../db/database.ts'
import { runMaintenance } from './schedule.ts'
import type { Ctx } from './context.ts'

export async function readSettings(sql: Sql): Promise<Settings> {
  const [row] = await sql.query<Settings>(`
    select default_review_duration as "defaultReviewDuration", max_reviews_per_day as "maxReviewsPerDay",
           desired_retention as "desiredRetention", maximum_interval_days as "maximumIntervalDays",
           default_review_time as "defaultReviewTime", timezone, timezone_confirmed as "timezoneConfirmed",
           auto_reschedule as "autoReschedule", theme, language
    from settings`)
  if (!row) throw new Error('The settings row is missing. Run the database migrations.')
  return row
}

export const schedulingOf = (s: Settings): SchedulingSettings => ({
  timezone: s.timezone, defaultReviewTime: s.defaultReviewTime,
  maxReviewsPerDay: s.maxReviewsPerDay, autoReschedule: s.autoReschedule,
})
export const fsrsOf = (s: Settings): FsrsParams => ({ desiredRetention: s.desiredRetention, maximumInterval: s.maximumIntervalDays })

const COLUMNS: Record<keyof SettingsUpdate, string> = {
  defaultReviewDuration: 'default_review_duration',
  maxReviewsPerDay: 'max_reviews_per_day',
  desiredRetention: 'desired_retention',
  maximumIntervalDays: 'maximum_interval_days',
  defaultReviewTime: 'default_review_time',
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
    await runMaintenance(sql, after, ctx.now())
    return after
  })
}
