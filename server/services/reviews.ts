import type { z } from 'zod'
import type { ReviewLog, ReviewResult, Topic } from '../../shared/types.ts'
import type { reviewSubmit } from '../../shared/schemas.ts'
import { ALGORITHM_VERSION, applyGrade, newCard, previewGrades, retrievability, type Grade, type StoredCard } from '../../shared/fsrs.ts'
import { placeAfterReview, placeNewTopic } from '../../shared/scheduling.ts'
import { lockSchedule, type Sql } from '../db/database.ts'
import { AppError, notFound } from '../errors.ts'
import { fsrsOf, readSettings, schedulingOf } from './settings.ts'
import { readLoad, writeSchedule } from './schedule.ts'
import { readTopic, writeMemory } from './topics.ts'
import type { Ctx } from './context.ts'

interface LogRow {
  id: string; topic_id: string; title: string; grade: Grade; reviewed_at: Date; time_spent_seconds: number | null
  scheduled_for: Date | null; next_review_at: Date; retrievability: number | null
  state_before: StoredCard; state_after: StoredCard; algorithm_version: string; source: ReviewLog['source']
}

async function readLogs(sql: Sql, where: string, params: unknown[]): Promise<ReviewLog[]> {
  const rows = await sql.query<LogRow>(`select l.*, t.title from review_logs l join topics t on t.id = l.topic_id ${where}`, params)
  return rows.map((r) => ({
    id: r.id, topicId: r.topic_id, topicTitle: r.title, grade: r.grade, reviewedAt: r.reviewed_at.toISOString(),
    timeSpentSeconds: r.time_spent_seconds, scheduledFor: r.scheduled_for?.toISOString() ?? null,
    nextReviewAt: r.next_review_at.toISOString(), retrievability: r.retrievability,
    stabilityBefore: r.state_before.stability, stabilityAfter: r.state_after.stability,
    difficultyBefore: r.state_before.difficulty, difficultyAfter: r.state_after.difficulty,
    algorithm: r.algorithm_version, source: r.source,
  }))
}

export function listReviews(ctx: Ctx, filter: { topicId?: string; since?: Date; limit?: number }): Promise<ReviewLog[]> {
  return ctx.db.asUser(ctx.userId, (sql) => readLogs(sql,
    `where ($1::uuid is null or l.topic_id = $1::uuid) and ($2::timestamptz is null or l.reviewed_at >= $2::timestamptz)
     order by l.reviewed_at desc, l.created_at desc limit $3`,
    [filter.topicId ?? null, filter.since?.toISOString() ?? null, filter.limit ?? 200]))
}

async function readCard(sql: Sql, topicId: string): Promise<StoredCard> {
  const [row] = await sql.query<{ card: StoredCard }>('select card from fsrs_states where topic_id = $1::uuid for update', [topicId])
  if (!row) throw notFound('Topic')
  return row.card
}

/** Whole days until the next review for each of the four grades, before the daily limit is applied. */
export function previewReview(ctx: Ctx, topicId: string): Promise<Record<Grade, number>> {
  return ctx.db.asUser(ctx.userId, async (sql) => previewGrades(await readCard(sql, topicId), ctx.now(), fsrsOf(await readSettings(sql))))
}

const CLOCK_SKEW_MS = 5 * 60_000

/**
 * Record one review: memory state, history and next date change together in a
 * single transaction, or not at all. The operation id makes a retry harmless.
 */
export function submitReview(ctx: Ctx, input: z.output<typeof reviewSubmit>, source?: 'mcp'): Promise<ReviewResult> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    await lockSchedule(sql)
    const [earlier] = await readLogs(sql, 'where l.operation_id = $1::uuid', [input.operationId])
    if (earlier) {
      if (earlier.topicId !== input.topicId || earlier.grade !== input.grade) {
        throw new AppError(409, 'operation_reused', 'This operation id was already used for a different review.')
      }
      return { review: earlier, topic: await readTopic(sql, ctx.appUrl, input.topicId), duplicate: true }
    }

    const now = ctx.now()
    const settings = await readSettings(sql)
    const topic = await readTopic(sql, ctx.appUrl, input.topicId)
    if (topic.archivedAt) throw new AppError(409, 'archived', 'This topic is archived. Restore it before reviewing.')
    const before = await readCard(sql, input.topicId)

    let at = input.reviewedAt ? new Date(input.reviewedAt) : now
    if (at.getTime() > now.getTime() + CLOCK_SKEW_MS) throw new AppError(422, 'future_review', 'A review cannot take place in the future.')
    if (at > now) at = now
    if ((input.expectedReps !== undefined && input.expectedReps !== before.reps) ||
        (before.lastReviewAt && at < new Date(before.lastReviewAt))) {
      throw new AppError(409, 'already_reviewed', 'This topic was already reviewed somewhere else after you opened it.', { reps: before.reps })
    }

    const params = fsrsOf(settings)
    const { card, intervalDays } = await applyGrade(before, input.grade, at, params)
    const load = await readLoad(sql, settings, now, input.topicId)
    const next = placeAfterReview(at, intervalDays, now, load, schedulingOf(settings))

    await writeMemory(sql, input.topicId, card)
    const [log] = await sql.query<{ id: string }>(
      `insert into review_logs (topic_id, operation_id, grade, reviewed_at, time_spent_seconds, scheduled_for, next_review_at,
         retrievability, state_before, state_after, desired_retention, maximum_interval, algorithm_version, source)
       values ($1::uuid, $2::uuid, $3, $4::timestamptz, $5, $6::timestamptz, $7::timestamptz, $8, $9::jsonb, $10::jsonb, $11, $12, $13, $14) returning id`,
      [input.topicId, input.operationId, input.grade, at.toISOString(), input.timeSpentSeconds ?? null, topic.schedule.nextReviewAt,
        next.toISOString(), retrievability(before, at), JSON.stringify(before), JSON.stringify(card),
        params.desiredRetention, params.maximumInterval, ALGORITHM_VERSION, source ?? (input.offline ? 'offline' : 'app')])
    await writeSchedule(sql, input.topicId, next, 'fsrs', false) // a manual date ends with the review

    const [review] = await readLogs(sql, 'where l.id = $1::uuid', [log!.id])
    return { review: review!, topic: await readTopic(sql, ctx.appUrl, input.topicId), duplicate: false }
  })
}

/**
 * Memory is always derived from history. After a correction the remaining
 * reviews are replayed through FSRS-7 with the parameters each one used.
 */
async function replay(sql: Sql, ctx: Ctx, topicId: string, keepManualDate: boolean): Promise<void> {
  const settings = await readSettings(sql)
  const now = ctx.now()
  const [topic] = await sql.query<{ created_at: Date; is_manual: boolean }>(
    'select t.created_at, s.is_manual from topics t join review_schedules s on s.topic_id = t.id where t.id = $1::uuid', [topicId])
  const logs = await sql.query<{ id: string; grade: Grade; reviewed_at: Date; desired_retention: number; maximum_interval: number }>(
    `select id, grade, reviewed_at, desired_retention, maximum_interval from review_logs
     where topic_id = $1::uuid order by reviewed_at, created_at`, [topicId])
  let card = await newCard(topicId, topic!.created_at)
  let last: { at: Date; intervalDays: number } | null = null
  for (const log of logs) {
    const result = await applyGrade(card, log.grade, log.reviewed_at, { desiredRetention: log.desired_retention, maximumInterval: log.maximum_interval })
    await sql.query('update review_logs set state_before = $2::jsonb, state_after = $3::jsonb, retrievability = $4, algorithm_version = $5 where id = $1::uuid',
      [log.id, JSON.stringify(card), JSON.stringify(result.card), retrievability(card, log.reviewed_at), ALGORITHM_VERSION])
    card = result.card
    last = { at: log.reviewed_at, intervalDays: result.intervalDays }
  }
  await writeMemory(sql, topicId, card)
  if (keepManualDate && topic!.is_manual) return
  const load = await readLoad(sql, settings, now, topicId)
  const s = schedulingOf(settings)
  const next = last ? placeAfterReview(last.at, last.intervalDays, now, load, s) : placeNewTopic(now, load, s)
  await writeSchedule(sql, topicId, next, last ? 'fsrs' : 'initial', false)
}

async function correct(ctx: Ctx, reviewId: string, change: (sql: Sql) => Promise<unknown>): Promise<Topic> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    await lockSchedule(sql)
    const [log] = await sql.query<{ topic_id: string }>('select topic_id from review_logs where id = $1::uuid', [reviewId])
    if (!log) throw notFound('Review')
    await change(sql)
    await replay(sql, ctx, log.topic_id, true)
    return readTopic(sql, ctx.appUrl, log.topic_id)
  })
}

export const deleteReview = (ctx: Ctx, reviewId: string) =>
  correct(ctx, reviewId, (sql) => sql.query('delete from review_logs where id = $1::uuid', [reviewId]))

export const changeGrade = (ctx: Ctx, reviewId: string, grade: Grade) =>
  correct(ctx, reviewId, (sql) => sql.query('update review_logs set grade = $2 where id = $1::uuid', [reviewId, grade]))
