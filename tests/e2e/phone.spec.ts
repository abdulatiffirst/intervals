/** The same app on a phone-sized touch screen. */
import type { Locator, Page } from '@playwright/test'
import { addDays } from '../../shared/time.ts'
import { at, dialog, expect, h1, inDays, midMonth, test } from './fixtures.ts'
import type { Topic } from '../../shared/types.ts'

const PATHS = ['/', '/review', '/calendar', '/calendar?view=week', '/calendar?view=day', '/topics', '/topics/new', '/labels', '/statistics', '/integrations', '/settings']
const LONG = 'Sehr-lange-Wörter-ohne-Leerzeichen-'.repeat(4)

/** A finger: press, optionally hold, move, lift. */
async function finger(page: Page, from: Locator, to: { x: number; y: number }, holdMs: number): Promise<void> {
  const b = (await from.boundingBox())!
  const start = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
  await page.waitForTimeout(holdMs)
  for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + ((to.x - start.x) * i) / 10, y: start.y + ((to.y - start.y) * i) / 10 }] })
  await page.waitForTimeout(80)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

for (const language of ['en', 'ru'] as const) for (const width of [390, 320]) {
  test(`no page is wider than the screen (${language}, ${width})`, async ({ page, api, addTopic }) => {
    test.setTimeout(120_000)
    await api('PATCH', '/settings', { language })
    const category = (await api('POST', '/categories', { name: LONG.slice(0, 80), color: '#9B59B6' })).body
    const t = await addTopic({ title: LONG, categoryId: category.id, tags: [LONG.slice(0, 60)], notes: [LONG], description: LONG })
    await api('POST', '/reviews', { operationId: crypto.randomUUID(), topicId: t.id, grade: 3 })
    await addTopic({ title: 'B' })
    await page.setViewportSize({ width, height: 700 })
    for (const path of [...PATHS, `/topics/${t.id}`, `/topics/${t.id}/edit`, `/review/${t.id}`]) {
        await page.goto(path)
        await expect(h1(page)).toBeVisible()
        await page.waitForLoadState('networkidle')
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} at ${width}`).toBeLessThanOrEqual(width)
        // iPhones zoom into a field with smaller text.
        const small = await page.locator('input:not([type=radio]):visible, select:visible, textarea:visible').evaluateAll((all) => all.filter((x) => parseFloat(getComputedStyle(x).fontSize) < 16).length)
        expect(small, `${path}: fields with small text`).toBe(0)
    }
  })
}

test('the bottom bar and "More" lead to every page', async ({ page }) => {
  await page.goto('/')
  const bar = page.getByRole('navigation', { name: 'Main menu' })
  for (const name of ['Review', 'Calendar', 'Topics', 'Dashboard']) {
    await bar.getByRole('link', { name }).tap()
    await expect(h1(page)).toHaveText(name)
  }
  for (const name of ['Categories & Tags', 'Statistics', 'Integrations', 'Settings']) {
    await bar.getByRole('button', { name: 'More' }).tap()
    await dialog(page).getByRole('link', { name }).tap()
    await expect(h1(page)).toHaveText(name)
    await expect(dialog(page)).toHaveCount(0)
  }
  expect((await bar.getByRole('link').first().boundingBox())!.height).toBeGreaterThanOrEqual(44)
})

test('grades stay within reach of the thumb below long notes', async ({ page, api, addTopic }) => {
  const t = await addTopic({ title: 'Long', notes: Array.from({ length: 40 }, (_, i) => `Note number ${i}`) })
  await page.goto(`/review/${t.id}`)
  await expect(page.getByRole('navigation', { name: 'Main menu' })).toHaveCount(0)
  for (const name of [/^Again/, /^Hard/, /^Good/, /^Easy/]) await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 })
  // The last note can be scrolled clear of the grades.
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
  const note = (await page.getByText('Note number 39').boundingBox())!
  expect(note.y + note.height).toBeLessThanOrEqual((await page.getByRole('region', { name: 'How well did you recall it?' }).boundingBox())!.y)
  await page.getByRole('button', { name: /^Hard/ }).tap()
  await expect(h1(page)).toHaveText('Review saved')
  expect((await api('GET', '/reviews')).body).toHaveLength(1)
})

test('calendar: hold and drag moves a review, a swipe only scrolls', async ({ page, api, addTopic }) => {
  const day = addDays(midMonth(), 3 - new Date(`${midMonth()}T00:00:00Z`).getUTCDay())
  const t = await addTopic({ title: 'Touch', nextReviewAt: at(day, '10:00') })
  const saved = async () => ((await api('GET', `/topics/${t.id}`)).body as Topic).schedule.nextReviewAt
  await page.goto(`/calendar?view=month&date=${day}`)
  const row = page.getByRole('button', { name: /^10:00 Touch/ })
  await row.scrollIntoViewIfNeeded()
  const target = (await page.locator(`[data-day="${addDays(day, 1)}"]:visible`).first().boundingBox())!
  const to = { x: target.x + target.width / 2, y: target.y + target.height / 2 }
  await finger(page, row, to, 30)
  await page.waitForTimeout(400)
  expect(await saved()).toBe(at(day, '10:00'))
  await page.goto(`/calendar?view=month&date=${day}`)
  await row.scrollIntoViewIfNeeded()
  const again = (await page.locator(`[data-day="${addDays(day, 1)}"]:visible`).first().boundingBox())!
  await finger(page, row, { x: again.x + again.width / 2, y: again.y + again.height / 2 }, 500)
  await expect.poll(saved).toBe(at(addDays(day, 1), '10:00'))
})

test('a topic is added by touch', async ({ page, api }) => {
  await page.goto('/topics/new')
  await page.getByLabel('Title', { exact: true }).fill('From the phone')
  await page.getByLabel('Note 1', { exact: true }).fill('first')
  await page.getByRole('button', { name: 'Add note' }).tap()
  await page.getByLabel('Note 2', { exact: true }).fill('second')
  await page.getByLabel('Next review').fill(`${inDays(2)}T08:15`)
  await page.getByRole('button', { name: 'Save' }).tap()
  await expect(h1(page)).toHaveText('From the phone')
  const [topic] = (await api('GET', '/topics')).body as Topic[]
  expect(topic!.notes.map((n) => n.content)).toEqual(['first', 'second'])
  expect(topic!.schedule.nextReviewAt).toBe(at(inDays(2), '08:15'))
})
