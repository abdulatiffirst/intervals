import { zonedToUtc } from '../../shared/time.ts'
import { at, expect, inDays, test, today } from './fixtures.ts'
import type { Topic } from '../../shared/types.ts'

test('every setting is saved and has its effect', async ({ page, api, addTopic }) => {
  const topics = [await addTopic({ title: 'A' }), await addTopic({ title: 'B' }), await addTopic({ title: 'C', nextReviewAt: at(inDays(20), '10:00') })]
  const one = topics[0]!
  await page.goto('/settings')
  const settings = async () => (await api('GET', '/settings')).body
  const set = async (label: string, value: string) => { await page.getByLabel(label, { exact: true }).fill(value); await page.getByLabel(label, { exact: true }).press('Enter') }

  await set('Default review duration (minutes)', '0')
  await expect(page.getByLabel('Default review duration (minutes)')).toHaveAccessibleDescription('Enter a number from 1 to 1,440.')
  expect((await settings()).defaultReviewDuration).toBe(20)
  await set('Default review duration (minutes)', '35')
  await expect(page.getByText('Settings saved.').first()).toBeVisible()
  await expect.poll(async () => (await settings()).defaultReviewDuration).toBe(35)
  expect((await addTopic({ title: 'D', nextReviewAt: at(inDays(30)) })).reviewDurationMinutes).toBe(35)

  await set('Maximum reviews per day', '1') // two topics are planned for today: one moves to tomorrow
  await expect.poll(async () => ((await api('GET', '/topics')).body as Topic[]).slice(0, 2).map((x) => x.schedule.source)).toEqual(['initial', 'capacity'])

  const before = (await api('GET', `/topics/${one.id}/preview`)).body
  await set('Desired retention', '95')
  await expect.poll(async () => (await settings()).desiredRetention).toBe(0.95)
  const stricter = (await api('GET', `/topics/${one.id}/preview`)).body
  expect(stricter[4]).toBeLessThan(before[4])
  await set('Longest interval (days)', '4')
  await expect.poll(async () => (await settings()).maximumIntervalDays).toBe(4)
  expect((await api('GET', `/topics/${one.id}/preview`)).body[4]).toBeLessThanOrEqual(4)

  await set('Review window starts', '10:00')
  await expect.poll(async () => (await settings()).reviewWindowStart).toBe('10:00')
  await set('Review window ends', '20:00')
  await expect.poll(async () => (await settings()).reviewWindowEnd).toBe('20:00')
  await set('Default review time', '18:30')
  await expect.poll(async () => (await settings()).defaultReviewTime).toBe('18:30')
  const reviewed = (await api('POST', '/reviews', { operationId: crypto.randomUUID(), topicId: one.id, grade: 4 })).body.topic as Topic
  expect(reviewed.schedule.nextReviewAt.slice(11)).toBe(at(today(), '18:30').slice(11))

  await page.getByLabel('Timezone').selectOption('Asia/Tokyo')
  await expect.poll(async () => (await settings()).timezone).toBe('Asia/Tokyo')
  const c = ((await api('GET', '/topics')).body as Topic[]).find((x) => x.title === 'C')!
  expect(c.schedule.nextReviewAt).toBe(zonedToUtc(inDays(20), '10:00', 'Asia/Tokyo').toISOString()) // still ten o'clock, now in Tokyo

  const auto = page.getByRole('switch', { name: 'Move missed reviews automatically' })
  await expect(auto).toBeChecked()
  await auto.click()
  await expect(auto).not.toBeChecked()
  await page.reload()
  await expect(auto).not.toBeChecked()
  await expect(page.getByLabel('Maximum reviews per day')).toHaveValue('1')
  await expect(page.getByLabel('Desired retention')).toHaveValue('95')
  await expect(page.getByText('Local mode has no password.')).toBeVisible()
})
