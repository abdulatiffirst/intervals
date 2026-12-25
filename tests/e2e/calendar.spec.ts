import type { Page } from '@playwright/test'
import { addDays } from '../../shared/time.ts'
import { at, dialog, dragTo, expect, h1, middle, midMonth, test, today } from './fixtures.ts'
import type { Topic } from '../../shared/types.ts'

/** A Wednesday in the middle of next month: the days around it are in the same week and month. */
const wednesday = addDays(midMonth(), 3 - new Date(`${midMonth()}T00:00:00Z`).getUTCDay())
const [thursday, friday] = [addDays(wednesday, 1), addDays(wednesday, 2)]
const cell = (page: Page, day: string) => page.locator(`[data-day="${day}"]:not([data-grid]):visible`)
const column = (page: Page, day: string) => page.locator(`[data-day="${day}"][data-grid]:visible`)
const HOUR = 72

test('month: an event is dragged to another day, keeps its time, and opens its topic', async ({ page, api, addTopic }) => {
  const t = await addTopic({ title: 'Kant', nextReviewAt: at(wednesday, '10:30') })
  const saved = async () => (await api('GET', `/topics/${t.id}`)).body as Topic
  await page.goto(`/calendar?view=month&date=${wednesday}`)
  const event = page.getByRole('button', { name: /^10:30 Kant, 20 min/ })
  await expect(cell(page, wednesday).getByRole('button', { name: /^10:30 Kant/ })).toBeVisible()
  await dragTo(page, event, cell(page, friday))
  await expect(page.getByText(/^Moved to /)).toBeVisible()
  await expect(cell(page, friday).getByRole('button', { name: /^10:30 Kant/ })).toBeVisible()
  const moved = await saved()
  expect(moved.schedule).toMatchObject({ nextReviewAt: at(friday, '10:30'), isManual: true })
  expect(moved.memory).toEqual(t.memory)
  // Escape gives up, and dropping an event where it was changes nothing.
  await dragTo(page, event, cell(page, wednesday), false)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await dragTo(page, event, cell(page, friday))
  await expect(cell(page, friday).getByRole('button', { name: /^10:30 Kant/ })).toBeVisible()
  expect(await saved()).toEqual(moved)
  await event.click()
  await expect(h1(page)).toHaveText('Kant')
})

test('week: an event is dragged to another day and hour, in steps of 15 minutes', async ({ page, api, addTopic }) => {
  const t = await addTopic({ title: 'Hume', reviewDurationMinutes: 50, nextReviewAt: at(wednesday, '10:00') })
  await page.goto(`/calendar?view=week&date=${wednesday}`)
  const event = page.getByRole('button', { name: /Hume, 50 min/ })
  const size = (await event.boundingBox())!
  expect(Math.round(size.height)).toBe((50 / 60) * HOUR - 2) // the length of the block is the duration
  const grid = (await column(page, thursday).boundingBox())!
  await dragTo(page, event, { x: grid.x + grid.width / 2, y: grid.y + 12.5 * HOUR + size.height / 2 + 5 })
  await expect(column(page, thursday).getByRole('button', { name: /^12:30 Hume/ })).toBeVisible()
  await expect.poll(async () => ((await api('GET', `/topics/${t.id}`)).body as Topic).schedule).toMatchObject({ nextReviewAt: at(thursday, '12:30'), isManual: true })
})

test('day: only the time changes', async ({ page, api, addTopic }) => {
  const t = await addTopic({ title: 'Locke', nextReviewAt: at(wednesday, '09:00') })
  await page.goto(`/calendar?view=day&date=${wednesday}`)
  const event = page.getByRole('button', { name: /^09:00 Locke/ })
  const start = await middle(event)
  await dragTo(page, event, { x: start.x, y: start.y + 1.75 * HOUR })
  await expect(page.getByRole('button', { name: /^10:45 Locke/ })).toBeVisible()
  await expect.poll(async () => ((await api('GET', `/topics/${t.id}`)).body as Topic).schedule.nextReviewAt).toBe(at(wednesday, '10:45'))
})

test('a full day offers the next free one, and refusing it puts the event back', async ({ page, api, addTopic }) => {
  await api('PATCH', '/settings', { maxReviewsPerDay: 1 })
  await addTopic({ title: 'Taken', nextReviewAt: at(thursday) })
  const t = await addTopic({ title: 'Moving', nextReviewAt: at(wednesday, '15:00') })
  await page.goto(`/calendar?view=month&date=${wednesday}`)
  const event = page.getByRole('button', { name: /^15:00 Moving/ })
  await dragTo(page, event, cell(page, thursday))
  await expect(dialog(page)).toContainText('That day is full')
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(cell(page, wednesday).getByRole('button', { name: /^15:00 Moving/ })).toBeVisible()
  await dragTo(page, event, cell(page, thursday))
  await dialog(page).getByRole('button', { name: /^Use / }).click()
  await expect(cell(page, friday).getByRole('button', { name: /^15:00 Moving/ })).toBeVisible()
  await expect.poll(async () => ((await api('GET', `/topics/${t.id}`)).body as Topic).schedule.nextReviewAt).toBe(at(friday, '15:00'))
})

test('a past day is refused', async ({ page, addTopic }) => {
  await page.setViewportSize({ width: 1280, height: 1200 })
  await addTopic({ title: 'Present', nextReviewAt: at(today(), '23:00') })
  await page.goto('/calendar')
  await expect(cell(page, today()).getByRole('button', { name: /^23:00 Present/ })).toBeVisible()
  const first = page.locator('[data-day]:visible').first()
  test.skip(await first.getAttribute('data-day') === today(), 'Today is the first day of the grid, so no past day is shown.')
  await dragTo(page, page.getByRole('button', { name: /^23:00 Present/ }), first)
  await expect(page.getByText('Choose today or a later day.')).toBeVisible()
  await expect(cell(page, today()).getByRole('button', { name: /^23:00 Present/ })).toBeVisible()
})

test('views, dates and crowded days', async ({ page, addTopic }) => {
  for (let i = 1; i <= 6; i++) await addTopic({ title: `Topic ${i}`, nextReviewAt: at(wednesday, '10:00') })
  await page.goto('/calendar')
  const heading = page.getByRole('heading', { level: 2 }).first()
  const thisMonth = await heading.textContent()
  await expect(page.getByRole('button', { name: 'Today' })).toBeDisabled()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(heading).not.toHaveText(thisMonth!)
  await expect(cell(page, wednesday)).toContainText('+3') // three are shown, three more are counted
  await cell(page, wednesday).getByRole('button', { name: '+3' }).click()
  await expect(page.getByRole('button', { name: 'Day', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(column(page, wednesday).getByRole('button', { name: /Topic \d/ })).toHaveCount(6)
  await expect(page.getByText('6 of 10')).toBeVisible()
  const boxes = await column(page, wednesday).getByRole('button', { name: /Topic \d/ }).evaluateAll((all) => all.map((x) => { const b = x.getBoundingClientRect(); return [b.left, b.right] }))
  boxes.sort((a, b) => a[0]! - b[0]!).forEach((b, i) => { if (i > 0) expect(b[0]).toBeGreaterThanOrEqual(boxes[i - 1]![1]!) }) // side by side, not on top of each other
  await page.getByRole('button', { name: 'Week', exact: true }).click()
  await expect(page.locator('[data-grid]:visible')).toHaveCount(7)
  await page.getByRole('button', { name: 'Today' }).click()
  await page.getByRole('button', { name: 'Month', exact: true }).click()
  await expect(heading).toHaveText(thisMonth!)
  await expect(page.getByText('Google Calendar is not connected.')).toBeVisible()
  await page.locator('main').getByRole('link', { name: 'Integrations' }).click()
  await expect(h1(page)).toHaveText('Integrations')
})
