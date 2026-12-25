// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { randomUUID } from 'node:crypto'
import { entries, createStore } from 'idb-keyval'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Outbox from '../../src/lib/outbox.ts'

/** The queue against a pretend server. Each call is answered by `respond`. */
type Call = { method: string; path: string; body: any }
let calls: Call[]
let respond: (call: Call) => Promise<Response> | Response
let box: typeof Outbox

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const refuse = (status: number, code: string) => json(status, { error: { code, message: `refused: ${code}` } })
const offline = () => Promise.reject(new TypeError('Failed to fetch'))
const stored = async () => (await entries<string, Outbox.Op>(createStore('intervals-outbox', 'ops'))).map(([, op]) => op)
const review = (topicId = randomUUID()) => ({ kind: 'review', body: { operationId: randomUUID(), topicId, grade: 3 as const, reviewedAt: new Date().toISOString() } }) as Outbox.Change
const create = (title = 'New') => ({ kind: 'create', body: { id: randomUUID(), title } }) as Outbox.Change

/** What happens when the page is reloaded: memory is gone, the stored changes are not. */
async function reload(): Promise<void> {
  vi.resetModules()
  box = await import('../../src/lib/outbox.ts')
  await box.loadOutbox()
}
beforeEach(async () => {
  calls = []
  respond = (c) => json(201, { saved: c.body })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const call = { method: init.method!, path: url.replace('/api', ''), body: init.body ? JSON.parse(String(init.body)) : undefined }
    calls.push(call)
    return respond(call)
  })
  await reload()
  await box.clearOutbox()
})
afterEach(() => { vi.unstubAllGlobals() })

describe('changes on this device', () => {
  it('are stored before they are sent, and removed only when the server confirms', async () => {
    const change = review()
    let during: Outbox.Op[] = []
    respond = async (c) => { during = await stored(); return json(201, c.body) }
    expect(await box.submit(change, 'A')).toEqual((change as any).body)
    expect(during).toMatchObject([{ kind: 'review', title: 'A', error: null }])
    expect(await stored()).toEqual([])
  })
  it('survive a lost connection and a reload, and are sent once with their original id and time', async () => {
    const change = review() as any
    respond = offline
    expect(await box.submit(change, 'A')).toBeNull()
    await reload()
    expect(box.pendingOps()).toHaveLength(1)
    expect(await box.flush()).toBe(0)
    respond = (c) => json(201, c.body)
    calls = []
    expect(await box.flush()).toBe(1)
    expect(calls).toEqual([{ method: 'POST', path: '/reviews', body: { ...change.body, offline: true } }])
    expect(await stored()).toEqual([])
    expect(await box.flush()).toBe(0)
    expect(calls).toHaveLength(1)
  })
  it.each([[500, 'internal'], [503, 'database_unavailable'], [429, 'rate_limited'], [401, 'unauthorized']])('stay when the server answers %i', async (status, code) => {
    respond = () => refuse(status, code)
    expect(await box.submit(review(), 'A')).toBeNull()
    expect(await stored()).toMatchObject([{ error: null }])
  })
  it('go out in order: a new topic before its review', async () => {
    respond = offline
    const topic = create() as any
    await box.submit(topic, 'A')
    await box.submit(review(topic.body.id), 'A')
    respond = (c) => json(201, c.body)
    calls = []
    expect(await box.flush()).toBe(2)
    expect(calls.map((c) => c.path)).toEqual(['/topics', '/reviews'])
  })
  it('wait behind an earlier change that cannot be sent yet', async () => {
    respond = offline
    await box.submit(create(), 'A')
    respond = (c) => (c.path === '/topics' ? refuse(500, 'internal') : json(201, c.body))
    calls = []
    expect(await box.submit(review(), 'A')).toBeNull()
    expect(calls.map((c) => c.path)).toEqual(['/topics'])
    expect(box.pendingOps()).toHaveLength(2)
  })
})

describe('refusals', () => {
  it('are reported at once and leave nothing behind', async () => {
    respond = () => refuse(409, 'day_full')
    await expect(box.submit(create(), 'A')).rejects.toMatchObject({ code: 'day_full', status: 409 })
    expect(await stored()).toEqual([])
  })
  it('are reported at once even when something else was waiting', async () => {
    respond = offline
    await box.submit(review(), 'Earlier')
    respond = (c) => (c.path === '/reviews' ? json(201, c.body) : refuse(409, 'day_full'))
    await expect(box.submit(create(), 'A')).rejects.toMatchObject({ code: 'day_full' })
    expect(await stored()).toEqual([])
  })
  it('of a change that waited keep it with the reason, without holding up the others, until you decide', async () => {
    respond = offline
    await box.submit(review(), 'Refused')
    await box.submit(create('Fine'), 'Fine')
    respond = (c) => (c.path === '/reviews' ? refuse(409, 'already_reviewed') : json(201, c.body))
    expect(await box.flush()).toBe(1)
    expect(await stored()).toMatchObject([{ title: 'Refused', error: expect.stringMatching(/\w/) }])
    await reload()
    expect(await box.flush()).toBe(0) // not repeated by itself
    respond = (c) => json(201, c.body)
    expect(await box.retry(box.pendingOps()[0]!)).toBe(1)
    expect(await stored()).toEqual([])
  })
})

describe('answers that arrive late or not at all', () => {
  it('gives each caller its own answer while a run is already sending', async () => {
    respond = offline
    await box.submit(create('First'), 'First')
    let release = () => {}
    const gate = new Promise<void>((r) => { release = r })
    respond = async (c) => { await gate; return json(201, { title: c.body.title }) }
    const running = box.flush()
    const second = box.submit(create('Second'), 'Second')
    const third = box.submit(create('Third'), 'Third')
    release()
    expect(await running).toBe(1)
    expect([await second, await third]).toEqual([{ title: 'Second' }, { title: 'Third' }])
    expect(calls.filter((c) => c.body.title === 'Second')).toHaveLength(1)
    expect(await stored()).toEqual([])
  })
  it('does not call an edit a conflict when its first attempt was saved but never answered', async () => {
    const saved = { title: 'B', importance: 3, category: null, description: '', reviewDurationMinutes: 20, notes: [{ content: 'n' }], tags: [{ name: 'X' }], schedule: { nextReviewAt: '2026-03-02T09:00:00.000Z' } }
    respond = (c) => (c.method === 'PATCH' ? refuse(409, 'version_conflict') : json(200, saved))
    const edit = (body: object) => ({ kind: 'update', topicId: randomUUID(), body: { expectedVersion: 1, ...body } }) as Outbox.Change
    expect(await box.submit(edit({ title: 'B', notes: ['n'], tags: ['x'] }), 'B')).toEqual(saved)
    await expect(box.submit(edit({ title: 'C' }), 'C')).rejects.toMatchObject({ code: 'version_conflict' })
  })
})
