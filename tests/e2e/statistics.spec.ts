import type { Page } from '@playwright/test'
import { at, expect, inDays, test } from './fixtures.ts'

const tile = (page: Page, label: string) => page.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) })

test('statistics count real reviews only, for the chosen period', async ({ page, api, addTopic }) => {
  await page.goto('/statistics')
  await expect(page.getByText('Statistics appear after your first review.')).toBeVisible()
  const a = await addTopic({ title: 'Alpha' })
  const b = await addTopic({ title: 'Beta' })
  const review = async (topicId: string, grade: number, daysAgo: number, timeSpentSeconds: number | null) => {
    const r = await api('POST', '/reviews', { operationId: crypto.randomUUID(), topicId, grade, reviewedAt: at(inDays(-daysAgo), '08:00'), timeSpentSeconds })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
  }
  await review(b.id, 4, 60, null)
  await review(a.id, 3, 20, 600)
  await review(a.id, 1, 3, 1200)
  await review(b.id, 3, 0, 300)
  await page.reload()
  // The last 30 days: three reviews, two of them repeats, one of those forgotten.
  await expect(tile(page, 'Reviews completed')).toContainText('3')
  await expect(tile(page, 'Observed retention')).toContainText('50%')
  await expect(tile(page, 'Observed retention')).toContainText('Repeat reviews: 2.')
  await expect(tile(page, 'Time spent')).toContainText('35 min')
  await expect(tile(page, 'Estimated retention')).toContainText(/\d+%/)
  await page.getByRole('button', { name: '7 days' }).click()
  await expect(tile(page, 'Reviews completed')).toContainText('2')
  await expect(page).toHaveURL(/range=7/)
  await page.getByRole('button', { name: 'All time' }).click()
  await expect(tile(page, 'Reviews completed')).toContainText('4')
  await page.getByRole('button', { name: '90 days' }).click()
  await expect(page.getByRole('img', { name: 'Reviews per day. 4 reviews' })).toBeVisible()
  await page.getByText('Show as table').click()
  await expect(page.getByRole('table').first().getByRole('row')).toHaveCount(91)

  const performance = page.getByRole('table').last()
  const order = () => performance.locator('tbody tr td:first-child').allTextContents()
  await performance.getByRole('button', { name: /^Topic/ }).click()
  expect(await order()).toEqual(['Alpha', 'Beta'])
  await performance.getByRole('button', { name: /^Topic/ }).click()
  expect(await order()).toEqual(['Beta', 'Alpha'])
  await expect(performance.getByRole('row', { name: /Alpha/ })).toContainText('0%')
  await expect(performance.getByRole('row', { name: /Beta/ })).toContainText('100%')

  // The same numbers, on the dashboard and through the API.
  await page.goto('/')
  await expect(page.locator('div').filter({ hasText: /^Recalled in reviews50%/ })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Reviews in the last 14 days. 2 reviews' })).toBeVisible()
  expect((await api('GET', '/stats?range=30')).body).toMatchObject({ completedReviews: 3, observedReviews: 2, observedRetention: 0.5, timeSpentSeconds: 2100 })
})
