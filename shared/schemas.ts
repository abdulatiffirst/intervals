/** Input validation shared by the web API, the MCP server and the forms. */
import { z } from 'zod'
import { isValidTimezone } from './time.ts'

export const uuid = z.uuid()
export const instant = z.iso.datetime({ offset: true })
export const grade = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)])
export const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'Use a six-digit hex colour such as #3498DB')

const title = z.string().trim().min(1).max(300)
const importance = z.number().int().min(1).max(5)
const minutes = z.number().int().min(1).max(1440)
const tagName = z.string().trim().min(1).max(60)
const note = z.string().trim().min(1).max(5000)
const description = z.string().max(20_000)

/** What to do when the chosen day is already at the daily maximum. */
const onFull = z.enum(['error', 'next']).default('error')

export const topicCreate = z.strictObject({
  /** Chosen by the client so that a retried or queued request cannot create the topic twice. */
  id: uuid.optional(),
  title,
  importance: importance.default(3),
  categoryId: uuid.nullable().default(null),
  tags: z.array(tagName).max(50).default([]),
  notes: z.array(note).max(500).default([]),
  description: description.default(''),
  reviewDurationMinutes: minutes.optional(),
  nextReviewAt: instant.optional(),
  onFull,
})
export type TopicCreate = z.input<typeof topicCreate>

export const topicUpdate = z.strictObject({
  title: title.optional(),
  importance: importance.optional(),
  categoryId: uuid.nullable().optional(),
  tags: z.array(tagName).max(50).optional(),
  notes: z.array(note).max(500).optional(),
  description: description.optional(),
  reviewDurationMinutes: minutes.optional(),
  nextReviewAt: instant.optional(),
  onFull,
  /** Rejects the edit if the topic changed since the client loaded it. */
  expectedVersion: z.number().int().positive().optional(),
})
export type TopicUpdate = z.input<typeof topicUpdate>

export const scheduleUpdate = z.strictObject({ nextReviewAt: instant, onFull })

export const reviewSubmit = z.strictObject({
  operationId: uuid,
  topicId: uuid,
  grade,
  reviewedAt: instant.optional(),
  timeSpentSeconds: z.number().int().min(0).max(86_400).nullable().optional(),
  /** Number of reviews the client saw; a mismatch means it was already reviewed elsewhere. */
  expectedReps: z.number().int().min(0).optional(),
  offline: z.boolean().default(false),
})
export type ReviewSubmit = z.input<typeof reviewSubmit>

export const categoryInput = z.strictObject({ name: z.string().trim().min(1).max(80), color: hexColor })
export const tagInput = z.strictObject({ name: tagName })

export const settingsUpdate = z.strictObject({
  defaultReviewDuration: minutes.optional(),
  maxReviewsPerDay: z.number().int().min(1).max(500).optional(),
  desiredRetention: z.number().min(0.7).max(0.97).optional(),
  maximumIntervalDays: z.number().int().min(1).max(36_500).optional(),
  defaultReviewTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').optional(),
  reviewWindowStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').optional(),
  reviewWindowEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM').optional(),
  timezone: z.string().refine(isValidTimezone, 'Unknown timezone').optional(),
  autoReschedule: z.boolean().optional(),
  theme: z.enum(['dark', 'light']).optional(),
  language: z.enum(['en', 'ru']).optional(),
})
export type SettingsUpdate = z.infer<typeof settingsUpdate>

export const statsRange = z.enum(['7', '30', '90', 'all'])
export type StatsRange = z.infer<typeof statsRange>
