import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test as base, type Locator, type Page } from '@playwright/test'
import type { Settings, Topic } from '../../shared/types.ts'
import { addDays, localDay, zonedToUtc } from '../../shared/time.ts'
import { openPglite } from '../../server/db/pglite.ts'
import { localToken, signIn, startServer, type Call, type LocalServer } from '../local-server.ts'
import { migrations, readTemplate } from '../template.ts'

/** Every worker drives its own real server with its own local database. Each test starts with an empty one. */
export const zone = process.env.E2E_ZONE!
export const today = () => localDay(new Date(), zone)
export const inDays = (n: number) => addDays(today(), n)
export const at = (day: string, time = '10:00') => zonedToUtc(day, time, zone).toISOString()
/** A day in the middle of next month: its neighbours are always in the same month view, and never in the past. */
export const midMonth = (n = 0) => { const d = new Date(`${today().slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(14 + n); return d.toISOString().slice(0, 10) }

const DEFAULTS: Partial<Settings> = {
  defaultReviewDuration: 20, maxReviewsPerDay: 10, desiredRetention: 0.9, maximumIntervalDays: 36_500, defaultReviewTime: '09:00', timezone: zone, autoReschedule: true, theme: 'dark', language: 'en',
}
interface Fixtures { api: Call; signedIn: boolean; expectedErrors: RegExp | null; addTopic: (body: object) => Promise<Topic> }

export const test = base.extend<Fixtures, { server: LocalServer; token: string }>({
  server: [async ({}, use) => { // eslint-disable-line no-empty-pattern -- Playwright reads the parameter list
    const data = mkdtempSync(join(tmpdir(), 'intervals-e2e-'))
    await (await openPglite(join(data, 'database'), migrations, readTemplate(process.env.E2E_TEMPLATE!))).close()
    const server = await startServer('dist/server/node.mjs', data)
    await use(server)
    await server.stop()
    rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }, { scope: 'worker' }],
  token: [async ({ server }, use) => { await use(await localToken(server)) }, { scope: 'worker' }],
  baseURL: async ({ server }, use) => { await use(server.url) },
  api: [async ({ server }, use) => {
    const call = await signIn(server)
    for (const path of ['topics', 'categories', 'tags']) for (const x of (await call('GET', `/${path}`)).body) await call('DELETE', `/${path}/${x.id}`)
    for (const c of (await call('GET', '/mcp')).body.connections) await call('DELETE', `/mcp/connections/${c.id}`)
    expect((await call('PATCH', '/settings', DEFAULTS)).status).toBe(200)
    await use(call)
  }, { auto: true }],
  addTopic: async ({ api }, use) => {
    await use(async (body) => { const r = await api('POST', '/topics', body); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body })
  },
  signedIn: [true, { option: true }],
  /** Any error in the browser console fails the test, except refusals (409, 422), blocked service workers and what a test announces. */
  expectedErrors: [null, { option: true }],
  page: async ({ page, token, signedIn, expectedErrors }, use) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(String(e)))
    page.on('console', (m) => { if (m.type() === 'error' && !/status of (409|422)|Offline support could not start/.test(m.text()) && !expectedErrors?.test(m.text())) errors.push(m.text()) })
    if (signedIn) await page.addInitScript((value) => localStorage.setItem('intervals.local', value), token)
    await use(page)
    expect(errors).toEqual([])
  },
})
export { expect }

export const h1 = (page: Page) => page.getByRole('heading', { level: 1 })
export const dialog = (page: Page) => page.getByRole('dialog')
export const middle = async (l: Locator) => { await l.scrollIntoViewIfNeeded(); const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
/** Drags like a hand does: press, move in steps, release. */
export async function dragTo(page: Page, from: Locator, target: Locator | { x: number; y: number }, release = true): Promise<void> {
  const start = await middle(from)
  const to = 'x' in target ? target : await target.boundingBox().then((b) => ({ x: b!.x + b!.width / 2, y: b!.y + b!.height / 2 }))
  expect(to.y, 'the target must be visible together with the start').toBeLessThan(page.viewportSize()!.height)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + 10, start.y + 10, { steps: 3 })
  await page.mouse.move(to.x, to.y, { steps: 12 })
  if (release) await page.mouse.up()
}
