/** MCP tools. Each one calls the same service the web app uses; there is no logic of its own here. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import type { Topic } from '../../shared/types.ts'
import { retrievability, type Grade } from '../../shared/fsrs.ts'
import { categoryInput, hexColor, instant, settingsUpdate, statsRange, tagInput, topicCreate, topicUpdate, uuid } from '../../shared/schemas.ts'
import { topicStatus } from '../../shared/status.ts'
import { localDay, localTime } from '../../shared/time.ts'
import { AppError, notFound } from '../errors.ts'
import type { Ctx } from '../services/context.ts'
import * as labels from '../services/labels.ts'
import * as reviews from '../services/reviews.ts'
import { getSettings, updateSettings } from '../services/settings.ts'
import { getStats } from '../services/stats.ts'
import * as topics from '../services/topics.ts'

const GRADE_NAMES = ['again', 'hard', 'good', 'easy'] as const
const gradeName = z.enum(GRADE_NAMES).describe('again = forgot, hard = recalled with difficulty, good = recalled, easy = recalled effortlessly')
const toGrade = (name: (typeof GRADE_NAMES)[number]) => (GRADE_NAMES.indexOf(name) + 1) as Grade
const topicId = uuid.describe('Topic id')
const whenFull = z.enum(['error', 'next']).default('error').describe('If that day is at the daily maximum: "error" refuses and names the next free date, "next" uses it')

const INSTRUCTIONS = `Intervals is the owner's spaced-repetition system. Its unit is a whole topic with bullet-point notes; there are no flashcards.
FSRS-7 decides when a topic is due. Only record_review changes memory; moving a date never does.
Record a review only after the owner has actually tried to recall the topic, and use the grade they give.
Dates are ISO 8601 with a UTC offset. The owner's timezone is in get_settings.`

export function createMcpServer(ctx: Ctx, onChange: () => void): McpServer {
  const server = new McpServer({ name: 'intervals', title: 'Intervals', version: '1.0.0' }, { instructions: INSTRUCTIONS })

  type Kind = 'read' | 'write' | 'destructive'
  function tool<S extends z.ZodRawShape>(name: string, title: string, description: string, kind: Kind, shape: S, run: (args: z.output<z.ZodObject<S>>) => Promise<unknown>): void {
    const handler = async (args: unknown) => {
      try {
        const value = await run(args as z.output<z.ZodObject<S>>)
        if (kind !== 'read') onChange()
        return { content: [{ type: 'text' as const, text: JSON.stringify(value ?? { ok: true }, null, 1) }] }
      } catch (error) {
        if (!(error instanceof AppError)) console.error(`MCP tool ${name} failed:`, error)
        const body = error instanceof AppError ? { error: error.code, message: error.message, details: error.details } : { error: 'internal', message: 'The operation failed. Nothing was changed.' }
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify(body) }] }
      }
    }
    server.registerTool(name, {
      title, description, inputSchema: z.strictObject(shape),
      annotations: { title, readOnlyHint: kind === 'read', destructiveHint: kind === 'destructive', openWorldHint: false },
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['intervals'] }] },
    }, handler as never)
  }

  const brief = (t: Topic, now: Date, tz: string) => ({
    id: t.id, title: t.title, importance: t.importance, category: t.category?.name ?? null, tags: t.tags.map((g) => g.name),
    status: topicStatus(t, now, tz), nextReviewAt: t.schedule.nextReviewAt, reviews: t.memory.reps,
    reviewDurationMinutes: t.reviewDurationMinutes, noteCount: t.notes.length,
  })
  const full = (t: Topic) => {
    const r = retrievability(t.memory, ctx.now())
    return { ...t, memory: { ...t.memory, estimatedRecallNow: r } }
  }
  const matches = (t: Topic, query: string) => {
    const text = [t.title, t.description, t.category?.name ?? '', ...t.tags.map((g) => g.name), ...t.notes.map((n) => n.content)].join('\n').toLowerCase()
    return query.toLowerCase().split(/\s+/).every((word) => text.includes(word))
  }

  // ---------------------------------------------------------------- topics
  tool('list_topics', 'List topics', 'List topics, optionally filtered and sorted. Returns summaries; use get_topic for notes.', 'read', {
    status: z.enum(['today', 'overdue', 'upcoming', 'archived', 'active', 'all']).default('active'),
    category_id: uuid.optional(), tag: z.string().optional().describe('Tag name'),
    sort: z.enum(['next_review', 'title', 'importance', 'created']).default('next_review'),
    limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0),
  }, async (a) => {
    const [all, { timezone }] = await Promise.all([topics.listTopics(ctx), getSettings(ctx)])
    const now = ctx.now()
    const found = all.filter((t) => {
      const status = topicStatus(t, now, timezone)
      return (a.status === 'all' || (a.status === 'active' ? status !== 'archived' : status === a.status)) &&
        (!a.category_id || t.category?.id === a.category_id) &&
        (!a.tag || t.tags.some((g) => g.name.toLowerCase() === a.tag!.toLowerCase()))
    })
    if (a.sort === 'title') found.sort((x, y) => x.title.localeCompare(y.title))
    if (a.sort === 'importance') found.sort((x, y) => y.importance - x.importance)
    if (a.sort === 'created') found.sort((x, y) => y.createdAt.localeCompare(x.createdAt))
    return { total: found.length, topics: found.slice(a.offset, a.offset + a.limit).map((t) => brief(t, now, timezone)) }
  })
  tool('search_topics', 'Search topics', 'Find topics whose title, notes, description, category or tags contain every word of the query.', 'read',
    { query: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(100).default(20) }, async (a) => {
      const [all, { timezone }] = await Promise.all([topics.listTopics(ctx), getSettings(ctx)])
      const found = all.filter((t) => matches(t, a.query))
      return { total: found.length, topics: found.slice(0, a.limit).map((t) => brief(t, ctx.now(), timezone)) }
    })
  tool('get_topic', 'Get topic', 'Everything about one topic: notes, description, schedule and FSRS memory.', 'read', { topic_id: topicId },
    async (a) => full(await topics.getTopic(ctx, a.topic_id)))
  tool('create_topic', 'Create topic', 'Create a topic. Without next_review_at it is scheduled immediately, on the first day with room.', 'write', {
    title: topicCreate.shape.title, importance: topicCreate.shape.importance.describe('1–5; organisational only, never affects FSRS'),
    category_id: topicCreate.shape.categoryId, tags: topicCreate.shape.tags.describe('Tag names; new ones are created'),
    notes: topicCreate.shape.notes.describe('Bullet points, in order'), description: topicCreate.shape.description,
    review_duration_minutes: topicCreate.shape.reviewDurationMinutes, next_review_at: topicCreate.shape.nextReviewAt, when_full: whenFull,
    id: uuid.optional().describe('Optional id chosen by you, so that repeating the call cannot create a second topic'),
  }, async (a) => full(await topics.createTopic(ctx, {
    id: a.id, title: a.title, importance: a.importance, categoryId: a.category_id, tags: a.tags, notes: a.notes, description: a.description,
    reviewDurationMinutes: a.review_duration_minutes, nextReviewAt: a.next_review_at, onFull: a.when_full,
  }, 'mcp')))
  tool('update_topic', 'Update topic', 'Change any field of a topic. Omitted fields stay. "notes" and "tags" replace the whole list.', 'write', {
    topic_id: topicId, title: topicUpdate.shape.title, importance: topicUpdate.shape.importance, category_id: topicUpdate.shape.categoryId.describe('null removes the category'),
    tags: topicUpdate.shape.tags, notes: topicUpdate.shape.notes, description: topicUpdate.shape.description,
    review_duration_minutes: topicUpdate.shape.reviewDurationMinutes, expected_version: topicUpdate.shape.expectedVersion.describe('From get_topic; refuses the edit if the topic changed since'),
  }, async (a) => full(await topics.updateTopic(ctx, a.topic_id, {
    title: a.title, importance: a.importance, categoryId: a.category_id, tags: a.tags, notes: a.notes, description: a.description,
    reviewDurationMinutes: a.review_duration_minutes, expectedVersion: a.expected_version, onFull: 'error',
  }, 'mcp')))
  tool('archive_topic', 'Archive or restore topic', 'Archive a topic (stops its reviews, keeps everything) or restore it.', 'write',
    { topic_id: topicId, archived: z.boolean().default(true) }, async (a) => full(await topics.setArchived(ctx, a.topic_id, a.archived)))
  tool('delete_topic', 'Delete topic permanently', 'Permanently delete a topic with its notes, memory and review history. Prefer archive_topic. Ask the owner first.', 'destructive',
    { topic_id: topicId }, (a) => topics.deleteTopic(ctx, a.topic_id))

  // ---------------------------------------------------------------- categories, tags
  tool('list_categories', 'List categories', 'All categories with colours and topic counts.', 'read', {}, () => labels.listCategories(ctx))
  tool('create_category', 'Create category', 'Create a category.', 'write', categoryInput.shape, (a) => labels.createCategory(ctx, a))
  tool('update_category', 'Update category', 'Rename or recolour a category.', 'write',
    { category_id: uuid, name: categoryInput.shape.name.optional(), color: hexColor.optional() }, (a) => labels.updateCategory(ctx, a.category_id, a))
  tool('delete_category', 'Delete category', 'Delete a category. Its topics stay and become uncategorised.', 'destructive', { category_id: uuid }, (a) => labels.deleteCategory(ctx, a.category_id))
  tool('list_tags', 'List tags', 'All tags with topic counts.', 'read', {}, () => labels.listTags(ctx))
  tool('create_tag', 'Create tag', 'Create a tag.', 'write', tagInput.shape, (a) => labels.createTag(ctx, a.name))
  tool('rename_tag', 'Rename tag', 'Rename a tag.', 'write', { tag_id: uuid, name: tagInput.shape.name }, (a) => labels.renameTag(ctx, a.tag_id, a.name))
  tool('delete_tag', 'Delete tag', 'Delete a tag. Topics that used it stay.', 'destructive', { tag_id: uuid }, (a) => labels.deleteTag(ctx, a.tag_id))

  // ---------------------------------------------------------------- reviews and memory
  tool('record_review', 'Record review', 'Record one completed review. Updates FSRS-7 memory and sets the next date.', 'write', {
    topic_id: topicId, grade: gradeName,
    operation_id: uuid.optional().describe('Optional id chosen by you. Repeating a call with the same id never records the review twice'),
    time_spent_seconds: z.number().int().min(0).max(86_400).optional(),
  }, async (a) => {
    if (!a.operation_id) {
      // Without an id a retry cannot be told apart from a new review, so refuse one that follows too quickly.
      const [last] = await reviews.listReviews(ctx, { topicId: a.topic_id, limit: 1 })
      if (last && ctx.now().getTime() - Date.parse(last.reviewedAt) < 120_000) {
        throw new AppError(409, 'just_reviewed', 'This topic was reviewed less than two minutes ago. If this really is another review, send a new operation_id.')
      }
    }
    const result = await reviews.submitReview(ctx, {
      operationId: a.operation_id ?? randomUUID(), topicId: a.topic_id, grade: toGrade(a.grade), timeSpentSeconds: a.time_spent_seconds, offline: false,
    }, 'mcp')
    return { duplicate: result.duplicate, review: result.review, nextReviewAt: result.topic.schedule.nextReviewAt, memory: result.topic.memory }
  })
  tool('get_review_history', 'Get review history', 'Completed reviews, newest first.', 'read',
    { topic_id: uuid.optional(), days: z.number().int().min(1).max(3650).optional(), limit: z.number().int().min(1).max(500).default(50) },
    (a) => reviews.listReviews(ctx, { topicId: a.topic_id, limit: a.limit, since: a.days ? new Date(ctx.now().getTime() - a.days * 86_400_000) : undefined }))
  tool('correct_review', 'Correct a review grade', 'Change the grade of a past review. Memory is recalculated by replaying the history through FSRS-7.', 'write',
    { review_id: uuid, grade: gradeName }, async (a) => full(await reviews.changeGrade(ctx, a.review_id, toGrade(a.grade))))
  tool('delete_review', 'Delete a review', 'Remove a review recorded by mistake. Memory is recalculated from the remaining history.', 'destructive',
    { review_id: uuid }, async (a) => full(await reviews.deleteReview(ctx, a.review_id)))
  tool('get_memory_state', 'Get FSRS memory state', 'FSRS-7 memory of a topic, the estimated chance of recall now, and the interval each grade would give.', 'read', { topic_id: topicId }, async (a) => {
    const topic = await topics.getTopic(ctx, a.topic_id)
    const preview = await reviews.previewReview(ctx, a.topic_id)
    return { ...full(topic).memory, intervalDaysByGrade: Object.fromEntries(GRADE_NAMES.map((n) => [n, preview[toGrade(n)]])) }
  })

  // ---------------------------------------------------------------- schedule
  tool('get_schedule', 'Get review schedule', 'Planned reviews grouped by local day, with the daily maximum.', 'read',
    { from: z.iso.date().optional().describe('YYYY-MM-DD, local day'), to: z.iso.date().optional() }, async (a) => {
      const [all, s] = await Promise.all([topics.listTopics(ctx), getSettings(ctx)])
      const days: Record<string, unknown[]> = {}
      for (const t of all) {
        const at = new Date(t.schedule.nextReviewAt)
        const day = localDay(at, s.timezone)
        if (t.archivedAt || (a.from && day < a.from) || (a.to && day > a.to)) continue
        ;(days[day] ??= []).push({ topicId: t.id, title: t.title, time: localTime(at, s.timezone), minutes: t.reviewDurationMinutes, chosenByHand: t.schedule.isManual })
      }
      return { timezone: s.timezone, today: localDay(ctx.now(), s.timezone), maxReviewsPerDay: s.maxReviewsPerDay, days }
    })
  tool('update_next_review', 'Move next review', 'Move the next review of a topic. Not a review: memory and history stay unchanged.', 'write',
    { topic_id: topicId, next_review_at: instant, when_full: whenFull }, async (a) => {
      const t = await topics.rescheduleTopic(ctx, a.topic_id, a.next_review_at, a.when_full, 'mcp')
      return { topicId: t.id, title: t.title, nextReviewAt: t.schedule.nextReviewAt }
    })

  // ---------------------------------------------------------------- statistics, settings
  tool('get_statistics', 'Get statistics', 'Review statistics. estimatedRetention is the FSRS estimate for now; observedRetention is what actually happened.', 'read',
    { range: statsRange.default('30').describe('Days, or "all"') }, (a) => getStats(ctx, a.range))
  tool('get_settings', 'Get settings', 'Application settings, including timezone, daily maximum and desired retention.', 'read', {}, () => getSettings(ctx))
  tool('update_settings', 'Update settings', 'Change application settings. Omitted settings stay.', 'write', settingsUpdate.shape, async (a) => {
    if (Object.keys(a).length === 0) throw notFound('Setting to change')
    return updateSettings(ctx, a)
  })
  return server
}
