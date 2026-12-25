import { at, dialog, expect, h1, inDays, test } from './fixtures.ts'
import type { ReviewLog, Topic } from '../../shared/types.ts'

test('a review shows everything at once, predicts the next date, and leads to the next topic', async ({ page, api, addTopic }) => {
  const a = await addTopic({ title: 'Osmosis', notes: ['Water moves', 'Through a membrane'], description: 'From low to high concentration' })
  await addTopic({ title: 'Diffusion' })
  await page.goto('/')
  await page.getByRole('link', { name: 'Start next review' }).click()
  await expect(h1(page)).toHaveText('Osmosis')
  // Nothing has to be revealed.
  for (const text of ['Recall the topic from memory first. Then check yourself against the notes below.', 'Water moves', 'Through a membrane', 'From low to high concentration']) await expect(page.getByText(text)).toBeInViewport()
  const grades = page.getByRole('region', { name: 'How well did you recall it?' }).getByRole('button')
  await expect(grades).toHaveCount(4)
  await expect(grades).toHaveText([/^Again/, /^Hard/, /^Good/, /^Easy/])
  const colours = await grades.evaluateAll((all) => all.map((x) => getComputedStyle(x).borderTopColor))
  expect(new Set(colours).size).toBe(4)
  await expect(grades.nth(2)).toHaveText(/\d+ days?$/)
  const days = Number(/(\d+) days?$/.exec((await grades.nth(2).textContent())!)![1])
  await grades.nth(2).click()

  await expect(h1(page)).toHaveText('Review saved')
  await expect(page.getByText(new RegExp(`^in ${days} days?\\.`))).toBeVisible()
  const saved = (await api('GET', `/topics/${a.id}`)).body as Topic
  expect(saved.schedule.nextReviewAt).toBe(at(inDays(days), '09:00'))
  expect(saved.memory.reps).toBe(1)
  await expect(page.getByText('1 left today')).toBeVisible()

  await page.getByRole('link', { name: 'Next: Diffusion' }).click()
  await expect(h1(page)).toHaveText('Diffusion')
  await page.keyboard.press('4')
  await expect(h1(page)).toHaveText('Review saved')
  await expect(page.getByText('That was the last one for today.')).toBeVisible()
  expect(((await api('GET', '/reviews')).body as ReviewLog[]).map((r) => r.grade)).toEqual([4, 3])
  await page.getByRole('link', { name: 'Dashboard' }).last().click()
  await expect(page.getByText(/^Nothing is due today\./)).toBeVisible()
})

test('pressing twice counts once', async ({ page, api, addTopic }) => {
  const t = await addTopic({ title: 'Twice' })
  await page.goto(`/review/${t.id}`)
  await page.route('**/api/reviews', async (route) => { await new Promise((r) => setTimeout(r, 300)); await route.continue() }) // a slow connection
  await page.getByRole('button', { name: /^Good/ }).dblclick()
  await page.keyboard.press('3')
  await page.keyboard.press('1')
  await expect(h1(page)).toHaveText('Review saved')
  expect((await api('GET', '/reviews')).body).toHaveLength(1)
})

test('a topic that was reviewed on another device meanwhile is not counted again', async ({ page, api, addTopic }) => {
  const t = await addTopic({ title: 'Elsewhere' })
  await page.goto(`/review/${t.id}`)
  await expect(page.getByRole('button', { name: /^Easy/ })).toBeEnabled()
  await api('POST', '/reviews', { operationId: crypto.randomUUID(), topicId: t.id, grade: 3 })
  await page.getByRole('button', { name: /^Easy/ }).click()
  await expect(page.getByText('This topic was already reviewed somewhere else after you opened it.')).toBeVisible()
  expect((await api('GET', '/reviews')).body).toHaveLength(1)
})

test('a wrong grade is corrected and a mistaken review deleted, and memory follows', async ({ page, api, addTopic }) => {
  const t = await addTopic({ title: 'Oops' })
  await api('POST', '/reviews', { operationId: crypto.randomUUID(), topicId: t.id, grade: 4 })
  await page.goto(`/topics/${t.id}`)
  const history = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Review history' }) })
  await expect(history).toContainText('Easy')
  const easy = (await api('GET', `/topics/${t.id}`)).body as Topic
  await history.getByRole('button', { name: 'Correct' }).click()
  await dialog(page).getByRole('button', { name: 'Again' }).click()
  await expect(history).toContainText('Again')
  const again = (await api('GET', `/topics/${t.id}`)).body as Topic
  expect(again.memory.stability).toBeLessThan(easy.memory.stability)
  expect(again.schedule.nextReviewAt < easy.schedule.nextReviewAt).toBe(true)
  await history.getByRole('button', { name: 'Correct' }).click()
  await dialog(page).getByRole('button', { name: 'Delete this review' }).click()
  await expect(history).toContainText('No reviews yet.')
  expect(((await api('GET', `/topics/${t.id}`)).body as Topic).memory).toMatchObject({ reps: 0, stability: 0, lastReviewAt: null })
})

test('the queue lists what is due and explains when nothing is', async ({ page, addTopic, api }) => {
  await addTopic({ title: 'Later', nextReviewAt: at(inDays(3), '09:00') })
  await page.goto('/review')
  await expect(page.getByText(/^You are done for today\. Next: Later/)).toBeVisible()
  const t = await addTopic({ title: 'Now' })
  await page.reload()
  await expect(page.getByText('1 waiting. Overdue topics come first.')).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main menu' }).getByRole('link', { name: /^Review/ })).toContainText('1')
  await page.getByRole('link', { name: 'Start review: Now' }).click()
  await expect(h1(page)).toHaveText('Now')
  await api('PUT', `/topics/${t.id}/archived`, { archived: true })
  await page.goto(`/review/${t.id}`)
  await expect(page.getByRole('heading', { name: 'This topic is archived and has no reviews.' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Good/ })).toBeDisabled()
})
