import { describe, expect, it } from 'vitest'
import { FSRS7_DEFAULT_WEIGHTS } from 'ts-fsrs/models/fsrs-7'
import { ALGORITHM_VERSION, applyGrade, GRADES, newCard, previewGrades, retrievability } from '../../shared/fsrs.ts'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync('node_modules/ts-fsrs/package.json', 'utf8')) as { version: string }

const p = { desiredRetention: 0.9, maximumInterval: 36_500 }
const start = new Date('2026-03-02T09:00:00Z')
const days = (from: Date, n: number) => new Date(from.getTime() + n * 86_400_000)

describe('FSRS-7', () => {
  it('is the model the version label claims', () => {
    expect(FSRS7_DEFAULT_WEIGHTS).toHaveLength(34) // FSRS-6 has 21
    expect(ALGORITHM_VERSION).toBe(`FSRS-7 (ts-fsrs ${pkg.version})`)
  })
  it('starts new and has no recall estimate', async () => {
    const card = await newCard('t', start)
    expect(card).toMatchObject({ cardId: 't', reps: 0, lapses: 0, stability: 0, stabilityFast: 0, lastReviewAt: null })
    expect(retrievability(card, start)).toBeNull()
  })
  it('gives each first grade the initial stability of its weight', async () => {
    const card = await newCard('t', start)
    for (const g of GRADES) {
      const { card: next } = await applyGrade(card, g, start, p)
      expect(next.stability).toBeCloseTo(FSRS7_DEFAULT_WEIGHTS[g - 1]!, 6)
      expect(next.stabilityFast).toBeCloseTo(FSRS7_DEFAULT_WEIGHTS[g - 1]! * 0.8, 6)
      expect(next).toMatchObject({ reps: 1, lastReviewAt: start.toISOString() })
    }
  })
  it('orders intervals Again ≤ Hard ≤ Good ≤ Easy and never plans under a day', async () => {
    let card = await newCard('t', start)
    let at = start
    for (let i = 0; i < 6; i++) {
      const v = await previewGrades(card, at, p)
      expect(v[1]).toBeGreaterThanOrEqual(1)
      expect(v[1] <= v[2] && v[2] <= v[3] && v[3] <= v[4]).toBe(true)
      const r = await applyGrade(card, 3, at, p)
      expect(r.intervalDays).toBe(v[3]) // the preview is what happens
      card = r.card
      at = days(at, r.intervalDays)
    }
  })
  it('grows stability on success, and on Again shrinks it and counts a lapse', async () => {
    const first = (await applyGrade(await newCard('t', start), 3, start, p)).card
    const good = (await applyGrade(first, 3, days(start, 5), p)).card
    const again = (await applyGrade(first, 1, days(start, 5), p)).card
    expect(good.stability).toBeGreaterThan(first.stability)
    expect(again.stability).toBeLessThan(first.stability)
    expect(again.difficulty).toBeGreaterThan(first.difficulty)
    expect([good.lapses, again.lapses]).toEqual([0, 1])
  })
  it('uses higher desired retention for shorter intervals, with the same memory state', async () => {
    const card = (await applyGrade(await newCard('t', start), 3, start, p)).card
    const at = days(start, 5)
    const relaxed = await applyGrade(card, 3, at, { ...p, desiredRetention: 0.8 })
    const strict = await applyGrade(card, 3, at, { ...p, desiredRetention: 0.95 })
    expect(strict.intervalDays).toBeLessThan(relaxed.intervalDays)
    expect(strict.card.stability).toBe(relaxed.card.stability)
    expect(strict.card.difficulty).toBe(relaxed.card.difficulty)
  })
  it('caps intervals at the configured maximum', async () => {
    const r = await applyGrade(await newCard('t', start), 4, start, { ...p, maximumInterval: 30 })
    expect(r.intervalDays).toBe(30)
  })
  it('estimates about the desired retention at the due time, falling over time', async () => {
    const card = (await applyGrade(await newCard('t', start), 3, start, p)).card
    expect(retrievability(card, new Date(card.dueAt))).toBeCloseTo(0.9, 2)
    expect(retrievability(card, days(start, 30))!).toBeLessThan(retrievability(card, days(start, 10))!)
  })
  it('survives a JSON round trip unchanged', async () => {
    const card = (await applyGrade(await newCard('t', start), 3, start, p)).card
    const at = days(start, 4)
    expect(await applyGrade(JSON.parse(JSON.stringify(card)), 2, at, p)).toEqual(await applyGrade(card, 2, at, p))
  })
})
