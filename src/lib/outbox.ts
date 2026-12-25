/**
 * Changes that must not get lost: reviews, new topics and topic edits.
 * Each one is written to IndexedDB before it is sent, and removed only when the
 * server has confirmed it. Its id makes sending it again harmless.
 */
import { createStore, del, entries, set, clear } from 'idb-keyval'
import { useSyncExternalStore } from 'react'
import type { ReviewSubmit, TopicCreate, TopicUpdate } from '../../shared/schemas.ts'
import type { ReviewResult, Topic } from '../../shared/types.ts'
import { api, errorText, RequestError } from './api.ts'

export type Change =
  | { kind: 'review'; body: ReviewSubmit }
  | { kind: 'create'; body: TopicCreate & { id: string } }
  | { kind: 'update'; topicId: string; body: TopicUpdate }
export type Op = Change & { id: string; title: string; createdAt: number; error: string | null }

const store = createStore('intervals-outbox', 'ops')
let ops: Op[] = []
const listeners = new Set<() => void>()
const changed = () => { ops = [...ops].sort((a, b) => a.createdAt - b.createdAt); listeners.forEach((l) => l()) }
export const useOutbox = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => ops)
export const pendingOps = () => ops

export async function loadOutbox(): Promise<void> {
  ops = (await entries<string, Op>(store)).map(([, op]) => op)
  changed()
}
const put = async (op: Op) => { await set(op.id, op, store); ops = [...ops.filter((o) => o.id !== op.id), op]; changed() }
export const discard = async (id: string) => { await del(id, store); ops = ops.filter((o) => o.id !== id); changed() }
export const clearOutbox = async () => { await clear(store); ops = []; changed() }

async function send(op: Op): Promise<Topic | ReviewResult> {
  if (op.kind === 'review') return api<ReviewResult>('POST', '/reviews', op.body)
  if (op.kind === 'create') return api<Topic>('POST', '/topics', op.body)
  try {
    return await api<Topic>('PATCH', `/topics/${op.topicId}`, op.body)
  } catch (error) {
    // The earlier attempt may have been saved although its answer never arrived.
    if (error instanceof RequestError && error.code === 'version_conflict') {
      const now = await api<Topic>('GET', `/topics/${op.topicId}`)
      if (sameContent(now, op.body)) return now
    }
    throw error
  }
}

export function sameContent(topic: Topic, b: TopicUpdate): boolean {
  const lower = (xs: string[]) => xs.map((x) => x.toLowerCase()).sort().join('\n')
  return (b.title === undefined || b.title === topic.title) && (b.importance === undefined || b.importance === topic.importance) &&
    (b.categoryId === undefined || b.categoryId === (topic.category?.id ?? null)) && (b.description === undefined || b.description === topic.description) &&
    (b.reviewDurationMinutes === undefined || b.reviewDurationMinutes === topic.reviewDurationMinutes) &&
    (b.notes === undefined || b.notes.join('\n') === topic.notes.map((n) => n.content).join('\n')) &&
    (b.tags === undefined || lower(b.tags) === lower(topic.tags.map((x) => x.name))) &&
    (b.nextReviewAt === undefined || Date.parse(b.nextReviewAt) === Date.parse(topic.schedule.nextReviewAt))
}

/**
 * Save on this device, then try the server.
 * Returns the server's answer, or null if the change is waiting for a connection.
 * A definite refusal (for example a full day) is thrown and nothing stays queued.
 */
export async function submit<T extends Topic | ReviewResult>(change: Change, title: string): Promise<T | null> {
  const id = change.kind === 'review' ? change.body.operationId : crypto.randomUUID()
  const op: Op = { ...change, id, title, createdAt: Date.now(), error: null }
  await put(op)
  // Earlier changes go first: a review may belong to a topic that is still waiting.
  if (running || ops.some((o) => o.id !== id && !o.error)) {
    const result: Result = {}
    awaited.set(id, result)
    try {
      await running?.catch(() => 0) // it may have started before this change existed
      await flush()
    } finally { awaited.delete(id) }
    if (result.error) throw result.error
    if (result.answer) return result.answer as T
    if (ops.some((o) => o.id === id)) return null
    // Another tab sent it: sending it again returns the stored result.
  }
  try {
    const result = (await send(op)) as T
    await discard(id)
    return result
  } catch (error) {
    if (error instanceof RequestError && (error.temporary || error.status === 401)) return null
    await discard(id)
    throw error
  }
}

interface Result { answer?: Topic | ReviewResult; error?: RequestError }
/** Changes that a submit() is waiting for while a flush sends them. */
const awaited = new Map<string, Result>()
let running: Promise<number> | null = null
/** Send everything that is waiting, oldest first. Returns how many the server confirmed. */
export function flush(): Promise<number> {
  running ??= (async () => {
    const work = async () => {
      let sent = 0
      for (const op of ops.filter((o) => !o.error)) {
        const waiting = awaited.get(op.id)
        try {
          const answer = await send(op.kind === 'review' && !waiting ? { ...op, body: { ...op.body, offline: true } } : op)
          if (waiting) waiting.answer = answer
          await discard(op.id)
          sent++
        } catch (error) {
          if (!(error instanceof RequestError) || error.temporary || error.status === 401) break
          if (waiting) { waiting.error = error; await discard(op.id) } // shown at once by the page that sent it
          else await put({ ...op, error: errorText(error) }) // kept, and shown to you, until you retry or discard it
        }
      }
      return sent
    }
    // One browser tab at a time.
    return navigator.locks ? navigator.locks.request('intervals-outbox', async () => { await loadOutbox(); return work() }) : work()
  })().finally(() => { running = null })
  return running
}

export async function retry(op: Op): Promise<number> {
  const change = op.kind === 'update' ? { ...op, body: { ...op.body, expectedVersion: undefined, onFull: 'next' as const } }
    : op.kind === 'create' ? { ...op, body: { ...op.body, onFull: 'next' as const } } : op
  await put({ ...change, error: null })
  return flush()
}
