/** Installation, the service worker, and work without a connection. These tests use the real service worker. */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Page } from '@playwright/test'
import sharp from 'sharp'
import { openPglite } from '../../server/db/pglite.ts'
import { dialog, expect, h1, test, zone } from './fixtures.ts'
import type { ReviewLog, Topic } from '../../shared/types.ts'
import { freePort, localToken, signIn, startServer } from '../local-server.ts'
import { migrations, readTemplate } from '../template.ts'

test.use({ serviceWorkers: 'allow', expectedErrors: /Failed to load resource|status of 50\d|ERR_/ })

const OFFLINE = 'No connection. Reviews and topic edits are kept on this device and sent later.'
/** Until the service worker controls the page and the loaded data is stored. */
async function ready(page: Page): Promise<void> {
  await page.evaluate(async () => { await navigator.serviceWorker.ready; if (!navigator.serviceWorker.controller) await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })) })
  await page.waitForTimeout(1_300)
}

test('the app can be installed: manifest, icons and start-up pictures are complete', async ({ page, context, server }) => {
  await page.goto('/')
  await ready(page)
  const cdp = await context.newCDPSession(page)
  const { errors, data } = await cdp.send('Page.getAppManifest')
  expect(errors).toEqual([])
  const manifest = JSON.parse(data!) as { name: string; display: string; start_url: string; icons: { src: string; sizes: string; purpose: string }[] }
  expect(manifest).toMatchObject({ name: 'Intervals', display: 'standalone', start_url: '/' })
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
  expect(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito')).toEqual([]) // test windows are private windows

  const size = async (path: string) => { const m = await sharp(Buffer.from(await (await fetch(server.address + path)).arrayBuffer())).metadata(); return `${m.width}x${m.height}` }
  for (const icon of manifest.icons) expect(await size(icon.src), icon.src).toBe(icon.sizes)
  expect(manifest.icons.map((i) => i.purpose)).toContain('maskable')
  // What iPhones and iPads read instead of the manifest.
  expect(await size((await page.locator('link[rel="apple-touch-icon"]').getAttribute('href'))!)).toBe('180x180')
  expect(await page.locator('meta[name="apple-mobile-web-app-capable"]').getAttribute('content')).toBe('yes')
  expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('viewport-fit=cover')
  const pictures = await page.locator('link[rel="apple-touch-startup-image"]').evaluateAll((all) => all.map((l) => ({ media: (l as HTMLLinkElement).media, path: new URL((l as HTMLLinkElement).href).pathname })))
  expect(pictures.length).toBeGreaterThan(10)
  for (const { media, path } of pictures) {
    const [w, h, ratio] = ['device-width: (\\d+)', 'device-height: (\\d+)', 'pixel-ratio: (\\d)'].map((p) => Number(new RegExp(p).exec(media)![1]))
    expect(await size(path), path).toBe(`${w! * ratio!}x${h! * ratio!}`)
  }
})

test('without a connection the app opens, and reviews, new topics and edits are kept and sent later', async ({ page, context, api, addTopic }) => {
  const a = await addTopic({ title: 'Osmosis', notes: ['Water moves'], description: 'Through a membrane' })
  const b = await addTopic({ title: 'Diffusion' })
  await page.goto('/')
  await expect(page.getByText('Osmosis').first()).toBeVisible()
  await ready(page)
  await context.setOffline(true)
  await page.goto('/topics') // a full page load, from the device
  await expect(page.getByText(OFFLINE)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Diffusion' })).toBeVisible()

  await page.goto(`/review/${a.id}`)
  await expect(page.getByText('Water moves')).toBeVisible()
  await page.getByRole('button', { name: /^Good/ }).click()
  await expect(h1(page)).toHaveText('Review saved on this device')
  await page.goto(`/review/${a.id}`) // it cannot be reviewed twice
  await expect(page.getByRole('heading', { name: 'A review of this topic is already waiting on this device.' })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Good/ })).toBeDisabled()

  await page.goto('/topics/new')
  await page.getByLabel('Title', { exact: true }).fill('Written on a train')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Topic saved on this device. It will be sent when you are online.')).toBeVisible()
  await page.goto(`/topics/${b.id}/edit`)
  await page.getByLabel('Title', { exact: true }).fill('Diffusion of gases')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('3 changes waiting on this device')).toBeVisible()
  await page.getByRole('button', { name: 'Show' }).click()
  for (const text of ['Review: Osmosis, Good', 'New topic: Written on a train', 'Edit: Diffusion of gases']) await expect(dialog(page).getByText(text)).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Close' }).click()
  expect((await api('GET', '/reviews')).body).toEqual([]) // really nothing sent yet

  await context.setOffline(false)
  await expect(page.getByText('3 changes waiting on this device')).toHaveCount(0)
  await expect(page.getByText(OFFLINE)).toHaveCount(0)
  expect(((await api('GET', '/reviews')).body as ReviewLog[]).map((r) => [r.topicId, r.grade, r.source])).toEqual([[a.id, 3, 'offline']])
  expect(((await api('GET', '/topics')).body as Topic[]).map((t) => t.title).sort()).toEqual(['Diffusion of gases', 'Osmosis', 'Written on a train'])
  await page.goto('/topics')
  await expect(page.getByRole('link', { name: 'Written on a train' })).toBeVisible()
})

test('a change the server refuses later is kept and can be saved again or discarded', async ({ page, context, api, addTopic }) => {
  const t = await addTopic({ title: 'Shared' })
  await page.goto(`/topics/${t.id}/edit`)
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Shared')
  await ready(page)
  await context.setOffline(true)
  await page.getByLabel('Title', { exact: true }).fill('From the phone')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('1 change waiting on this device')).toBeVisible()
  await api('PATCH', `/topics/${t.id}`, { title: 'From the computer' })
  await context.setOffline(false)
  await expect(page.getByText('1 change could not be saved')).toBeVisible()
  expect((await api('GET', `/topics/${t.id}`)).body.title).toBe('From the computer')
  await page.getByRole('button', { name: 'Show' }).click()
  await expect(dialog(page)).toContainText('This topic was changed somewhere else after you opened it.')
  await dialog(page).getByRole('button', { name: 'Save my version' }).click()
  await expect(page.getByText('1 change could not be saved')).toHaveCount(0)
  expect((await api('GET', `/topics/${t.id}`)).body.title).toBe('From the phone')
})

test.describe('with its own server', () => {
  test.use({ signedIn: false })
  // Each of these tests unpacks a second database, thousands of small files, which is slow on a busy PC.
  test.describe.configure({ timeout: 120_000 })
  /** A server that a test may stop, change and start again. It serves a copy of the build. */
  async function own() {
    const dir = mkdtempSync(join(tmpdir(), 'intervals-e2e-'))
    mkdirSync(join(dir, 'data'))
    await (await openPglite(join(dir, 'data', 'database'), migrations, readTemplate(process.env.E2E_TEMPLATE!))).close()
    for (const folder of ['dist/client', 'supabase/migrations']) { mkdirSync(join(dir, folder), { recursive: true }); cpSync(folder, join(dir, folder), { recursive: true }) }
    const port = await freePort()
    const start = () => startServer(resolve('dist/server/node.mjs'), join(dir, 'data'), { port, cwd: dir })
    return { dir, start, remove: () => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) }
  }

  test('a server that does not answer is treated like a missing connection', async ({ page }) => {
    const { start, remove } = await own()
    let server = await start()
    const call = await signIn(server)
    await call('PATCH', '/settings', { timezone: zone })
    const t = (await call('POST', '/topics', { title: 'Patience' })).body as Topic
    const token = await localToken(server)
    await page.addInitScript((value) => localStorage.setItem('intervals.local', value), token)
    await page.goto(`${server.url}/review/${t.id}`)
    await expect(h1(page)).toHaveText('Patience')
    await ready(page)
    await server.stop()
    await page.getByRole('button', { name: /^Easy/ }).click()
    await expect(h1(page)).toHaveText('Review saved on this device')
    await expect(page.getByText(OFFLINE)).toBeVisible()
    await page.getByRole('button', { name: 'Send now' }).click()
    await expect(page.getByText('No connection to the server.')).toBeVisible()
    await page.reload() // the pages come from the device
    await expect(page.getByText('1 change waiting on this device')).toBeVisible()
    server = await start()
    await page.getByRole('button', { name: 'Send now' }).click()
    await expect(page.getByText('1 change waiting on this device')).toHaveCount(0)
    expect(((await (await signIn(server))('GET', '/reviews')).body as ReviewLog[]).map((r) => r.grade)).toEqual([4])
    await server.stop()
    remove()
  })

  test('a new version is announced and starts when you agree', async ({ page }) => {
    const { dir, start, remove } = await own()
    const server = await start()
    const token = await localToken(server)
    await page.addInitScript((value) => localStorage.setItem('intervals.local', value), token)
    await page.goto(server.url)
    await expect(h1(page)).toHaveText('Dashboard')
    await ready(page)
    const file = join(dir, 'dist', 'client', 'sw.js')
    const source = readFileSync(file, 'utf8')
    const version = /'intervals-([^']+)'/.exec(source)![1]!
    writeFileSync(file, source.replace(`intervals-${version}`, 'intervals-next'))
    await page.reload()
    await expect(page.getByText('A new version is ready.')).toBeVisible()
    expect(await page.evaluate(() => caches.keys())).toEqual(expect.arrayContaining([`intervals-${version}`, 'intervals-next']))
    await Promise.all([page.waitForEvent('load'), page.getByRole('status').getByRole('button', { name: 'Reload' }).click()])
    await expect(h1(page)).toHaveText('Dashboard')
    await expect(page.getByText('A new version is ready.')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => caches.keys())).toEqual(['intervals-next'])
    await server.stop()
    remove()
  })
})

test('private data never enters the file cache', async ({ page, addTopic }) => {
  await addTopic({ title: 'Secret plan' })
  await page.goto('/topics')
  await expect(page.getByText('Secret plan')).toBeVisible()
  await ready(page)
  const cached = await page.evaluate(async () => {
    const found: string[] = []
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) found.push(new URL(r.url).pathname)
    return found
  })
  expect(cached).toContain('/')
  expect(cached.filter((p) => /^\/(api|oauth|mcp|authorize|\.well-known)/.test(p))).toEqual([])
})
