import type { Stats } from '../../shared/types.ts'
import type { StatsRange } from '../../shared/schemas.ts'
import { GRADES, retrievability, type Grade } from '../../shared/fsrs.ts'
import { addDays, daysBetween, localDay, zonedToUtc } from '../../shared/time.ts'
import { readSettings } from './settings.ts'
import type { Ctx } from './context.ts'

const mean = (xs: number[]) => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length)

export function getStats(ctx: Ctx, range: StatsRange): Promise<Stats> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    const { timezone } = await readSettings(sql)
    const now = ctx.now()
    const today = localDay(now, timezone)
    const from = range === 'all' ? null : addDays(today, 1 - Number(range))
    const logs = await sql.query<{ topic_id: string; grade: Grade; reviewed_at: Date; time_spent_seconds: number | null; repeat: boolean }>(
      `select topic_id, grade, reviewed_at, time_spent_seconds, (state_before ->> 'reps')::int > 0 as repeat
       from review_logs where $1::timestamptz is null or reviewed_at >= $1::timestamptz order by reviewed_at`,
      [from ? zonedToUtc(from, '00:00', timezone).toISOString() : null])
    const states = await sql.query<{
      id: string; title: string; archived: boolean; reps: number
      stability: number; stability_fast: number; difficulty: number; last_review_at: Date | null
    }>(
      `select t.id, t.title, t.archived_at is not null as archived, f.reps, f.stability, f.stability_fast, f.difficulty, f.last_review_at
       from topics t join fsrs_states f on f.topic_id = t.id order by lower(t.title)`)

    const grades: Record<Grade, number> = { 1: 0, 2: 0, 3: 0, 4: 0 }
    const perDay = new Map<string, number>()
    for (const log of logs) {
      grades[log.grade]++
      const day = localDay(log.reviewed_at, timezone)
      perDay.set(day, (perDay.get(day) ?? 0) + 1)
    }
    const first = from ?? (logs[0] ? localDay(logs[0].reviewed_at, timezone) : today)
    const activity = Array.from({ length: daysBetween(first, today) + 1 }, (_, i) => {
      const day = addDays(first, i)
      return { day, count: perDay.get(day) ?? 0 }
    })

    const topics = states.filter((s) => s.reps > 0).map((s) => {
      const own = logs.filter((l) => l.topic_id === s.id)
      const repeats = own.filter((l) => l.repeat)
      return {
        id: s.id, title: s.title, archived: s.archived, reviews: own.length,
        successRate: mean(repeats.map((l) => Number(l.grade > 1))),
        stability: s.stability, difficulty: s.difficulty,
        retrievability: retrievability({
          stability: s.stability, stabilityFast: s.stability_fast, difficulty: s.difficulty,
          lastReviewAt: s.last_review_at?.toISOString() ?? null,
        }, now),
      }
    })
    const active = topics.filter((t) => !t.archived)
    const repeats = logs.filter((l) => l.repeat)
    const timed = logs.filter((l) => l.time_spent_seconds !== null)
    return {
      range,
      completedReviews: GRADES.reduce((n, g) => n + grades[g], 0),
      timeSpentSeconds: timed.reduce((n, l) => n + l.time_spent_seconds!, 0),
      timedReviews: timed.length,
      estimatedRetention: mean(active.map((t) => t.retrievability!)),
      estimatedTopics: active.length,
      observedRetention: mean(repeats.map((l) => Number(l.grade > 1))),
      observedReviews: repeats.length,
      grades, activity, topics,
      averageStability: mean(active.map((t) => t.stability)),
      averageDifficulty: mean(active.map((t) => t.difficulty)),
    }
  })
}
