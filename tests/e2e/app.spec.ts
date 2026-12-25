import { expect, h1, test } from './fixtures.ts'

const PAGES = [['Dashboard', '/'], ['Review', '/review'], ['Calendar', '/calendar'], ['Topics', '/topics'], ['Categories & Tags', '/labels'], ['Statistics', '/statistics'], ['Integrations', '/integrations'], ['Settings', '/settings']] as const

test.describe('signing in', () => {
  test.use({ signedIn: false, expectedErrors: /status of 401/ })
  test('opens on this computer, survives a reload, and leaves nothing behind after signing out', async ({ page, addTopic }) => {
    await addTopic({ title: 'Private topic' })
    await page.goto('/topics')
    await expect(h1(page)).toHaveText('Local mode')
    await expect(page.getByText('Private topic')).toHaveCount(0)
    await page.getByRole('button', { name: 'Open Intervals' }).click()
    await expect(page.getByText('Private topic')).toBeVisible()
    await page.reload()
    await expect(page.getByText('Private topic')).toBeVisible()
    await page.goto('/topics/new')
    await page.getByLabel('Title', { exact: true }).fill('Unfinished')
    await page.getByRole('link', { name: 'Settings' }).click()
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(h1(page)).toHaveText('Local mode')
    await page.waitForTimeout(1_200) // longer than the delay with which data is written to the cache
    const left = await page.evaluate(async () => {
      const read = (name: string, store: string) => new Promise<unknown[]>((done) => {
        const open = indexedDB.open(name)
        open.onsuccess = () => { const all = open.result.transaction(store).objectStore(store).getAll(); all.onsuccess = () => done(all.result) }
      })
      return { keys: Object.keys(localStorage).sort(), cached: JSON.stringify(await read('intervals-cache', 'queries')), queued: await read('intervals-outbox', 'ops') }
    })
    expect(left.keys).not.toContain('intervals.local')
    expect(left.keys.filter((k) => k.includes('draft'))).toEqual([])
    expect(left.cached).not.toContain('Private topic')
    expect(left.queued).toEqual([])
    await page.goto('/topics')
    await expect(h1(page)).toHaveText('Local mode')
  })
  test('shows the sign-in page again when the session is no longer accepted', async ({ page }) => {
    await page.goto('/')
    await page.getByRole('button', { name: 'Open Intervals' }).click()
    await expect(h1(page)).toHaveText('Dashboard')
    await page.evaluate(() => localStorage.setItem('intervals.local', 'no-longer-valid'))
    await page.getByRole('link', { name: 'Statistics' }).click()
    await expect(page.getByRole('alert')).toHaveText('Your session has ended. Sign in again.')
  })
})

test('every page opens from the menu, and an unknown address says so', async ({ page, addTopic }) => {
  await addTopic({ title: 'A' })
  await page.goto('/')
  const menu = page.getByRole('navigation', { name: 'Main menu' })
  for (const [name, path] of PAGES) {
    await menu.getByRole('link', { name }).click()
    await expect(h1(page)).toHaveText(name)
    expect(new URL(page.url()).pathname).toBe(path)
    await expect(page).toHaveTitle(`${name} · Intervals`)
    await expect(menu.locator('[aria-current="page"]')).toHaveAccessibleName(new RegExp(`^${name}`))
  }
  await page.goBack()
  await expect(h1(page)).toHaveText('Integrations')
  await page.goto('/nothing/here')
  await expect(page.getByText('This page does not exist.')).toBeVisible()
  await page.getByRole('link', { name: 'Go to Dashboard' }).click()
  await expect(h1(page)).toHaveText('Dashboard')
})

test('the sidebar collapses and stays that way', async ({ page }) => {
  await page.goto('/')
  await expect(h1(page)).toHaveText('Dashboard')
  const width = async () => Math.round((await page.getByRole('navigation', { name: 'Main menu' }).boundingBox())!.width)
  const wide = await width()
  await page.getByRole('button', { name: 'Collapse sidebar' }).click()
  expect(await width()).toBeLessThan(wide / 2)
  await page.reload()
  await page.getByRole('link', { name: 'Topics', exact: true }).click() // icons keep their names
  await expect(h1(page)).toHaveText('Topics')
  await page.getByRole('button', { name: 'Expand sidebar' }).click()
  expect(await width()).toBe(wide)
})

test('language and theme change at once, without a reload, and are remembered', async ({ page, api }) => {
  await page.goto('/settings')
  await page.evaluate(() => { (window as any).samePage = true })
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  const dark = await background()
  await page.getByRole('button', { name: 'Light' }).click()
  await expect.poll(background).not.toBe(dark)
  await page.getByRole('button', { name: 'Русский' }).click()
  await expect(h1(page)).toHaveText('Настройки')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
  for (const [link, title] of [['Обзор', 'Обзор'], ['Темы', 'Темы'], ['Статистика', 'Статистика']] as const) {
    await page.getByRole('navigation', { name: 'Главное меню' }).getByRole('link', { name: link }).click()
    await expect(h1(page)).toHaveText(title)
  }
  expect(await page.evaluate(() => (window as any).samePage)).toBe(true)
  expect((await api('GET', '/settings')).body).toMatchObject({ theme: 'light', language: 'ru' })
  await page.reload()
  await expect(h1(page)).toHaveText('Статистика')
  expect(await background()).not.toBe(dark)
})

test('the first timezone is taken from the device', async ({ page, api, server, token }) => {
  // A new installation has no confirmed timezone; this one was confirmed by the test setup.
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const r = await fetch(`${server.address}/api/settings`, { headers: { authorization: `Bearer ${token}` } })
    return route.fulfill({ json: { ...(await r.json() as object), timezone: 'UTC', timezoneConfirmed: false } })
  })
  const saved = page.waitForRequest((r) => r.url().endsWith('/api/settings') && r.method() === 'PATCH')
  await page.goto('/')
  expect((await saved).postDataJSON()).toEqual({ timezone: process.env.E2E_ZONE })
  await expect.poll(async () => (await api('GET', '/settings')).body.timezoneConfirmed).toBe(true)
})
