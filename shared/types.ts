/** Shapes returned by the API. */
import type { Grade } from './fsrs.ts'

export interface Settings {
  defaultReviewDuration: number
  maxReviewsPerDay: number
  desiredRetention: number
  maximumIntervalDays: number
  defaultReviewTime: string
  reviewWindowStart: string
  reviewWindowEnd: string
  timezone: string
  timezoneConfirmed: boolean
  autoReschedule: boolean
  theme: 'dark' | 'light'
  language: 'en' | 'ru'
}

export interface Category { id: string; name: string; color: string; topicCount: number }
export interface Tag { id: string; name: string; topicCount: number }

export interface Memory {
  state: 'new' | 'learning' | 'review' | 'relearning'
  stability: number
  stabilityFast: number
  difficulty: number
  reps: number
  lapses: number
  scheduledDays: number
  fsrsDueAt: string
  lastReviewAt: string | null
  algorithm: string
}

export type ScheduleSource = 'initial' | 'fsrs' | 'manual' | 'google' | 'mcp' | 'missed' | 'capacity' | 'event_deleted'
export type EventSync = 'off' | 'synced' | 'pending' | 'error'

export interface Topic {
  id: string
  title: string
  importance: number
  description: string
  reviewDurationMinutes: number
  archivedAt: string | null
  version: number
  createdAt: string
  updatedAt: string
  category: { id: string; name: string; color: string } | null
  tags: { id: string; name: string }[]
  notes: { id: string; content: string }[]
  memory: Memory
  schedule: { nextReviewAt: string; isManual: boolean; source: ScheduleSource }
  calendar: { status: EventSync; error: string | null }
}

export interface ReviewLog {
  id: string
  topicId: string
  topicTitle: string
  grade: Grade
  reviewedAt: string
  timeSpentSeconds: number | null
  scheduledFor: string | null
  nextReviewAt: string
  retrievability: number | null
  stabilityBefore: number
  stabilityAfter: number
  difficultyBefore: number
  difficultyAfter: number
  algorithm: string
  source: 'app' | 'offline' | 'mcp'
}

export interface ReviewResult {
  review: ReviewLog
  topic: Topic
  /** true when this submission had already been stored and was not applied again. */
  duplicate: boolean
}

export interface Stats {
  range: '7' | '30' | '90' | 'all'
  completedReviews: number
  timeSpentSeconds: number
  timedReviews: number
  /** Mean FSRS recall estimate right now, over topics reviewed at least once. */
  estimatedRetention: number | null
  estimatedTopics: number
  /** Share of repeat reviews in the range graded Hard, Good or Easy. */
  observedRetention: number | null
  observedReviews: number
  grades: Record<Grade, number>
  activity: { day: string; count: number }[]
  topics: {
    id: string
    title: string
    archived: boolean
    reviews: number
    successRate: number | null
    stability: number
    difficulty: number
    retrievability: number | null
  }[]
  averageStability: number | null
  averageDifficulty: number | null
}

export interface GoogleStatus {
  configured: boolean
  missing: string[]
  status: 'disconnected' | 'connected' | 'reauth_required' | 'calendar_missing'
  email: string | null
  calendarName: string | null
  lastSyncedAt: string | null
  lastError: string | null
  webhookActive: boolean
  counts: { synced: number; pending: number; error: number }
  redirectUri: string
}

export type SyncEvent = 'calendar_created' | 'reconnected' | 'disconnected' | 'event_moved' | 'event_placed' | 'event_deleted' | 'conflict'
  | 'full_resync' | 'push_failed' | 'sync_failed' | 'webhook'
export interface SyncDetails { title?: string; at?: string; name?: string; error?: string }
export interface SyncLog { id: number; createdAt: string; level: 'info' | 'warning' | 'error'; event: SyncEvent; details: SyncDetails }

export interface McpStatus {
  endpoint: string
  connections: { id: string; kind: 'oauth' | 'personal'; label: string; createdAt: string; lastUsedAt: string | null }[]
}

export interface PublicConfig {
  mode: 'supabase' | 'local'
  supabaseUrl: string | null
  supabaseKey: string | null
  /** Names of missing or invalid variables; never their values. */
  problems: string[]
}

export interface ApiError { error: { code: string; message: string; details?: unknown } }
