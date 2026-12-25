import { z } from 'zod'
import type { EventSync, Memory, ScheduleSource, Settings, Topic } from '../../shared/types.ts'
import type { topicCreate, topicUpdate } from '../../shared/schemas.ts'
import { ALGORITHM_VERSION, newCard, type StoredCard } from '../../shared/fsrs.ts'
import { placeNewTopic, placeOnOrAfter } from '../../shared/scheduling.ts'
import { localDay, localTime } from '../../shared/time.ts'
import { lockSchedule, type Sql } from '../db/database.ts'
import { AppError, notFound } from '../errors.ts'
import { desiredEvent } from '../google/event.ts'
import { readSettings, schedulingOf } from './settings.ts'
import { readLoad, reschedule, resolveRequested, runMaintenance, writeSchedule } from './schedule.ts'
import type { Ctx } from './context.ts'

const STATES = ['new', 'learning', 'review', 'relearning'] as const satisfies Memory['state'][]

interface Row {
  id: string; title: string; importance: number; description: string; review_duration_minutes: number
  archived_at: Date | null; version: number; created_at: Date; updated_at: Date
  category: Topic['category']; tags: Topic['tags']; notes: Topic['notes']
  state: number; stability: number; stability_fast: number; difficulty: number; reps: number; lapses: number
  scheduled_days: number; fsrs_due_at: Date; last_review_at: Date | null; algorithm_version: string
  next_review_at: Date; is_manual: boolean; source: ScheduleSource
  connected: boolean; synced_hash: string | null; event_error: string | null; language: Settings['language']
}

export async function readTopics(sql: Sql, appUrl: string, ids?: string[]): Promise<Topic[]> {
  const rows = await sql.query<Row>(`
    select t.*,
      case when c.id is null then null else json_build_object('id', c.id, 'name', c.name, 'color', c.color) end as category,
      coalesce((select json_agg(json_build_object('id', g.id, 'name', g.name) order by lower(g.name))
                from topic_tags tt join tags g on g.id = tt.tag_id where tt.topic_id = t.id), '[]') as tags,
      coalesce((select json_agg(json_build_object('id', n.id, 'content', n.content) order by n.position)
                from topic_notes n where n.topic_id = t.id), '[]') as notes,
      f.state, f.stability, f.stability_fast, f.difficulty, f.reps, f.lapses, f.scheduled_days, f.fsrs_due_at,
      f.last_review_at, f.algorithm_version,
      s.next_review_at, s.is_manual, s.source,
      (select calendar_connected()) as connected, e.synced_hash, e.last_error as event_error, (select language from settings) as language
    from topics t
    join fsrs_states f on f.topic_id = t.id
    join review_schedules s on s.topic_id = t.id
    left join categories c on c.id = t.category_id
    left join calendar_events e on e.topic_id = t.id
    where $1::uuid[] is null or t.id = any($1::uuid[])
    order by s.next_review_at, t.id`, [ids ?? null])
  return rows.map((r) => {
    let sync: EventSync = 'off'
    if (r.connected && !r.archived_at) {
      const wanted = desiredEvent({
        id: r.id, title: r.title, importance: r.importance,
        reviewDurationMinutes: r.review_duration_minutes, categoryName: r.category?.name ?? null, nextReviewAt: r.next_review_at,
      }, appUrl, r.language)
      sync = r.synced_hash === wanted.hash ? 'synced' : r.event_error ? 'error' : 'pending'
    }
    return {
      id: r.id, title: r.title, importance: r.importance, description: r.description,
      reviewDurationMinutes: r.review_duration_minutes,
      archivedAt: r.archived_at?.toISOString() ?? null, version: r.version,
      createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
      category: r.category, tags: r.tags, notes: r.notes,
      memory: {
        state: STATES[r.state]!, stability: r.stability, stabilityFast: r.stability_fast, difficulty: r.difficulty,
        reps: r.reps, lapses: r.lapses, scheduledDays: r.scheduled_days, fsrsDueAt: r.fsrs_due_at.toISOString(),
        lastReviewAt: r.last_review_at?.toISOString() ?? null, algorithm: r.algorithm_version,
      },
      schedule: { nextReviewAt: r.next_review_at.toISOString(), isManual: r.is_manual, source: r.source },
      calendar: { status: sync, error: sync === 'error' ? r.event_error : null },
    }
  })
}

export async function readTopic(sql: Sql, appUrl: string, id: string): Promise<Topic> {
  const [topic] = await readTopics(sql, appUrl, [id])
  if (!topic) throw notFound('Topic')
  return topic
}

/** Every topic, after missed reviews have been moved. */
export function listTopics(ctx: Ctx): Promise<Topic[]> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    await runMaintenance(sql, await readSettings(sql), ctx.now())
    return readTopics(sql, ctx.appUrl)
  })
}

export function getTopic(ctx: Ctx, id: string): Promise<Topic> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    await runMaintenance(sql, await readSettings(sql), ctx.now())
    return readTopic(sql, ctx.appUrl, id)
  })
}

async function checkCategory(sql: Sql, id: string | null): Promise<void> {
  if (id && (await sql.query('select 1 from categories where id = $1::uuid', [id])).length === 0) throw notFound('Category')
}

async function writeNotes(sql: Sql, topicId: string, notes: string[]): Promise<void> {
  await sql.query('delete from topic_notes where topic_id = $1::uuid', [topicId])
  if (notes.length === 0) return
  await sql.query(
    `insert into topic_notes (topic_id, position, content)
     select $1::uuid, n.ord - 1, n.content from unnest($2::text[]) with ordinality as n(content, ord)`, [topicId, notes])
}

/** Tags are given by name; unknown names are created. */
async function writeTags(sql: Sql, topicId: string, names: string[]): Promise<void> {
  const unique = [...new Map(names.map((n) => [n.toLowerCase(), n])).values()]
  await sql.query('delete from topic_tags where topic_id = $1::uuid', [topicId])
  if (unique.length === 0) return
  await sql.query('insert into tags (name) select * from unnest($1::text[]) on conflict do nothing', [unique])
  await sql.query(
    `insert into topic_tags (topic_id, tag_id)
     select $1::uuid, id from tags where lower(btrim(name)) in (select lower(btrim(x)) from unnest($2::text[]) x)`, [topicId, unique])
}

export async function writeMemory(sql: Sql, topicId: string, card: StoredCard): Promise<void> {
  await sql.query(
    `insert into fsrs_states (topic_id, state, stability, stability_fast, difficulty, reps, lapses, scheduled_days, fsrs_due_at, last_review_at, algorithm_version, card)
     values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz, $10::timestamptz, $11, $12::jsonb)
     on conflict (topic_id) do update set state = excluded.state, stability = excluded.stability, stability_fast = excluded.stability_fast,
       difficulty = excluded.difficulty, reps = excluded.reps, lapses = excluded.lapses, scheduled_days = excluded.scheduled_days,
       fsrs_due_at = excluded.fsrs_due_at, last_review_at = excluded.last_review_at, algorithm_version = excluded.algorithm_version, card = excluded.card`,
    [topicId, card.state, card.stability, card.stabilityFast, card.difficulty, card.reps, card.lapses, card.scheduledDays,
      card.dueAt, card.lastReviewAt, ALGORITHM_VERSION, JSON.stringify(card)])
}

export function createTopic(ctx: Ctx, input: z.output<typeof topicCreate>, source: 'manual' | 'mcp' = 'manual'): Promise<Topic> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    await lockSchedule(sql)
    if (input.id) {
      const [existing] = await readTopics(sql, ctx.appUrl, [input.id])
      if (existing) return existing // a retry of a request that already succeeded
    }
    const now = ctx.now()
    const settings = await readSettings(sql)
    await runMaintenance(sql, settings, now)
    await checkCategory(sql, input.categoryId)
    const load = await readLoad(sql, settings, now)
    const at = input.nextReviewAt
      ? resolveRequested(new Date(input.nextReviewAt), input.onFull, load, settings, now)
      : placeNewTopic(now, load, schedulingOf(settings))

    const [row] = await sql.query<{ id: string }>(
      `insert into topics (id, title, importance, category_id, description, review_duration_minutes, created_at)
       values (coalesce($1::uuid, gen_random_uuid()), $2, $3, $4::uuid, $5, $6, $7::timestamptz) returning id`,
      [input.id ?? null, input.title, input.importance, input.categoryId, input.description,
        input.reviewDurationMinutes ?? settings.defaultReviewDuration, now.toISOString()])
    const id = row!.id
    await writeNotes(sql, id, input.notes)
    await writeTags(sql, id, input.tags)
    await writeMemory(sql, id, await newCard(id, now))
    await writeSchedule(sql, id, at, input.nextReviewAt ? source : 'initial', Boolean(input.nextReviewAt))
    return readTopic(sql, ctx.appUrl, id)
  })
}

export function updateTopic(ctx: Ctx, id: string, input: z.output<typeof topicUpdate>, source: 'manual' | 'mcp' = 'manual'): Promise<Topic> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    await lockSchedule(sql)
    const [current] = await sql.query<{ version: number }>('select version from topics where id = $1::uuid for update', [id])
    if (!current) throw notFound('Topic')
    if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
      throw new AppError(409, 'version_conflict', 'This topic was changed somewhere else after you opened it.', { version: current.version })
    }
    if (input.categoryId !== undefined) await checkCategory(sql, input.categoryId)
    await sql.query(
      `update topics set title = coalesce($2, title), importance = coalesce($3::smallint, importance),
         category_id = case when $4::boolean then $5::uuid else category_id end,
         description = coalesce($6, description), review_duration_minutes = coalesce($7::int, review_duration_minutes)
       where id = $1::uuid`,
      [id, input.title ?? null, input.importance ?? null, input.categoryId !== undefined, input.categoryId ?? null,
        input.description ?? null, input.reviewDurationMinutes ?? null])
    if (input.notes) await writeNotes(sql, id, input.notes)
    if (input.tags) await writeTags(sql, id, input.tags)
    if (input.nextReviewAt) {
      await reschedule(sql, await readSettings(sql), ctx.now(), id, new Date(input.nextReviewAt), input.onFull, source)
    }
    return readTopic(sql, ctx.appUrl, id)
  })
}

export function rescheduleTopic(ctx: Ctx, id: string, nextReviewAt: string, onFull: 'error' | 'next', source: 'manual' | 'mcp' = 'manual'): Promise<Topic> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    await reschedule(sql, await readSettings(sql), ctx.now(), id, new Date(nextReviewAt), onFull, source)
    return readTopic(sql, ctx.appUrl, id)
  })
}

export function setArchived(ctx: Ctx, id: string, archived: boolean): Promise<Topic> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    await lockSchedule(sql)
    const topic = await readTopic(sql, ctx.appUrl, id)
    if (Boolean(topic.archivedAt) === archived) return topic
    if (!archived) {
      // Coming back: keep the old date if it is still ahead and has room, otherwise the next free day.
      const now = ctx.now()
      const settings = await readSettings(sql)
      const old = new Date(topic.schedule.nextReviewAt)
      const today = localDay(now, settings.timezone)
      const oldDay = localDay(old, settings.timezone)
      const load = await readLoad(sql, settings, now, id)
      const at = placeOnOrAfter(oldDay < today ? today : oldDay, localTime(old, settings.timezone), load, schedulingOf(settings))
      if (at.getTime() !== old.getTime()) await writeSchedule(sql, id, at, oldDay < today ? 'missed' : 'capacity', topic.schedule.isManual)
    }
    await sql.query('update topics set archived_at = $2::timestamptz where id = $1::uuid', [id, archived ? ctx.now().toISOString() : null])
    return readTopic(sql, ctx.appUrl, id)
  })
}

/** Permanent. The topic's notes, memory and history go with it; its Google event is removed by the next sync. */
export function deleteTopic(ctx: Ctx, id: string): Promise<void> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    if ((await sql.query('delete from topics where id = $1::uuid returning id', [id])).length === 0) throw notFound('Topic')
  })
}

/** The date a new topic would get if it were created now. */
export function suggestNextReview(ctx: Ctx): Promise<string> {
  return ctx.db.asUser(ctx.userId, async (sql) => {
    const settings = await readSettings(sql)
    const now = ctx.now()
    await runMaintenance(sql, settings, now)
    return placeNewTopic(now, await readLoad(sql, settings, now), schedulingOf(settings)).toISOString()
  })
}
