/**
 * FSRS-7, through ts-fsrs. This file is the only place that talks to the library.
 *
 * The library keeps intervals as fractional days, and "Again" can ask for
 * another look within seconds. A topic is reviewed as a whole and planned by
 * calendar day, so the planned interval is rounded to whole days with a minimum
 * of one. The unrounded FSRS result is stored untouched in the memory state.
 */
import { DefaultScheduler } from 'ts-fsrs'
import { curve, FSRS7_DEFAULT_WEIGHTS } from 'ts-fsrs/models/fsrs-7'

export const ALGORITHM_VERSION = 'FSRS-7 (ts-fsrs 6.0.1)'
export const GRADES = [1, 2, 3, 4] as const
export type Grade = (typeof GRADES)[number]

export interface FsrsParams {
  desiredRetention: number
  maximumInterval: number
}

const create = (p: FsrsParams) =>
  DefaultScheduler({
    version: 'FSRS-7',
    desiredRetention: p.desiredRetention,
    maximumInterval: p.maximumInterval,
    enableShortTerm: false, // no minute-long learning steps: topics are planned by day
    enableFuzz: false, // the same review always gives the same result
  })
type Scheduler = Awaited<ReturnType<typeof create>>
export type Card = ReturnType<Scheduler['newCard']>
/** The card as JSON: dates are ISO strings. */
export type StoredCard = Omit<Card, 'dueAt' | 'lastReviewAt'> & { dueAt: string; lastReviewAt: string | null }

const schedulers = new Map<string, Promise<Scheduler>>()
function scheduler(p: FsrsParams): Promise<Scheduler> {
  const key = `${p.desiredRetention}|${p.maximumInterval}`
  let s = schedulers.get(key)
  if (!s) {
    s = create(p)
    schedulers.set(key, s)
  }
  return s
}

const store = (card: Card): StoredCard => ({
  ...card,
  dueAt: card.dueAt.toISOString(),
  lastReviewAt: card.lastReviewAt ? card.lastReviewAt.toISOString() : null,
})
const load = (card: StoredCard): Card => ({
  ...card,
  dueAt: new Date(card.dueAt),
  lastReviewAt: card.lastReviewAt ? new Date(card.lastReviewAt) : null,
}) as Card

const DEFAULTS: FsrsParams = { desiredRetention: 0.9, maximumInterval: 36_500 }

export async function newCard(topicId: string, now: Date): Promise<StoredCard> {
  return { ...store((await scheduler(DEFAULTS)).newCard({ now })), cardId: topicId }
}

const wholeDays = (scheduledDays: number, p: FsrsParams) =>
  Math.min(Math.max(1, Math.round(scheduledDays)), p.maximumInterval)

export interface GradeResult {
  card: StoredCard
  /** Days until the next planned review, at least 1. */
  intervalDays: number
}

export async function applyGrade(card: StoredCard, grade: Grade, at: Date, p: FsrsParams): Promise<GradeResult> {
  const result = (await scheduler(p)).review({ card: load(card), grade, now: at })
  return { card: store(result.card as Card), intervalDays: wholeDays(result.card.scheduledDays, p) }
}

export async function previewGrades(card: StoredCard, at: Date, p: FsrsParams): Promise<Record<Grade, number>> {
  const out = {} as Record<Grade, number>
  for (const item of (await scheduler(p)).preview({ card: load(card), now: at })) {
    out[item.grade as Grade] = wholeDays(item.card.scheduledDays, p)
  }
  return out
}

export interface MemoryNumbers {
  stability: number
  stabilityFast: number
  difficulty: number
  lastReviewAt: string | null
}

/** Estimated probability (0–1) of recalling the topic at `at`; null until it has been reviewed once. */
export function retrievability(m: MemoryNumbers, at: Date): number | null {
  if (!m.lastReviewAt) return null
  const elapsed = Math.max(0, (at.getTime() - Date.parse(m.lastReviewAt)) / 86_400_000)
  return curve(FSRS7_DEFAULT_WEIGHTS, elapsed, m).retrievability
}
