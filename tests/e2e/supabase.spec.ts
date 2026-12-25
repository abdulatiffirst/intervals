/** The hosted setup, against a stand-in for Supabase: setup scripts, sign-in, and the Vercel function. */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { fakeSupabase } from '../fake-supabase.ts'
import { freePort } from '../local-server.ts'

const OWNER = { email: 'owner@example.test', password: 'first-password-1' }
const STRANGER = { email: 'stranger@example.test', password: 'other-password-1' }
let supabase: Awaited<ReturnType<typeof fakeSupabase>>
let env: NodeJS.ProcessEnv
const running: ChildProcess[] = []

test.describe.configure({ mode: 'serial' })
test.use({ serviceWorkers: 'block' })

const script = (name: string, ...args: string[]) => new Promise<{ code: number; text: string }>((done) => {
  execFile(process.execPath, [`scripts/${name}.ts`, ...args], { env }, (error, out, err) => done({ code: error ? Number(error.code) : 0, text: out + err }))
})
async function serve(entry: string, extra: NodeJS.ProcessEnv = {}): Promise<string> {
  const port = await freePort()
  const url = `http://localhost:${port}`
  const child = spawn(process.execPath, [entry], { env: { ...env, PORT: String(port), APP_URL: url, ...extra }, stdio: ['ignore', 'inherit', 'inherit'] })
  running.push(child)
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/api/config`).then((r) => r.status, () => 0), { timeout: 20_000 }).toBe(200)
  return url
}
test.beforeAll(async () => {
  test.setTimeout(90_000)
  supabase = await fakeSupabase()
  env = {
    ...process.env, NODE_ENV: '', VERCEL: '', DATABASE_CA_CERT: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', INTERVALS_OPEN: '', INTERVALS_API_PORT: '',
    APP_URL: 'http://localhost:5173', SUPABASE_URL: supabase.url, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', DATABASE_URL: supabase.databaseUrl,
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'), CRON_SECRET: 'cron-secret-for-tests-only-0123456789',
  }
})
test.afterAll(async () => { for (const c of running) { if (c.exitCode === null) { c.kill(); await new Promise((r) => c.once('exit', r)) } } await supabase.stop() })

test('the setup scripts create the tables, set the owner and check the result', async () => {
  test.setTimeout(90_000)
  expect(await script('verify-db')).toMatchObject({ code: 1, text: expect.stringContaining('Run: npm run db:migrate') })
  expect((await script('create-owner', OWNER.email)).text).toMatch(/No account with the address|tables do not exist/)
  const migrated = await script('migrate')
  expect(migrated).toMatchObject({ code: 0, text: expect.stringContaining('20261225000002_integrations') })
  expect((await script('migrate')).text).toContain('already up to date')
  expect((await script('create-owner', OWNER.email)).code).toBe(1)
  await supabase.addAccount(OWNER.email, OWNER.password)
  await supabase.addAccount(STRANGER.email, STRANGER.password)
  expect(await script('create-owner', OWNER.email)).toMatchObject({ code: 0, text: expect.stringContaining('is now the owner') })
  const verified = await script('verify-db')
  expect(verified.text).not.toContain('FAIL')
  expect(verified.code).toBe(0)
})

const signIn = async (page: Page, { email, password }: typeof OWNER) => {
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in' }).click()
}

test('only the owner gets in, and can change and reset the password', async ({ page, browser }) => {
  test.setTimeout(90_000)
  const url = await serve('dist/server/node.mjs')
  await page.goto(`${url}/topics`)
  await signIn(page, { ...OWNER, password: 'wrong-password' })
  await expect(page.getByText('Wrong email or password.')).toBeVisible()
  await signIn(page, STRANGER)
  await expect(page.getByText('This account is not the owner of this installation.')).toBeVisible()
  await signIn(page, OWNER)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Topics')
  await page.goto(`${url}/topics/new`)
  await page.getByLabel('Title', { exact: true }).fill('Stored in Postgres')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Stored in Postgres')
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Stored in Postgres')

  await page.goto(`${url}/settings`)
  await expect(page.getByText(OWNER.email)).toBeVisible()
  const change = async (current: string, next: string) => {
    await page.getByLabel('Current password').fill(current)
    await page.getByLabel('New password', { exact: true }).fill(next)
    await page.getByLabel('Repeat new password').fill(next)
    await page.getByRole('button', { name: 'Change password' }).click()
  }
  await change('not-the-password', 'second-password-2')
  await expect(page.getByText('The current password is not right.')).toBeVisible()
  await change(OWNER.password, 'second-password-2')
  await expect(page.getByText('Password changed.')).toBeVisible()
  await page.getByRole('button', { name: 'Sign out' }).click()

  await page.getByLabel('Email').fill(OWNER.email)
  await page.getByRole('button', { name: 'Forgot password?' }).click()
  await expect(page.getByText('If this address belongs to the owner, a reset link is on its way.')).toBeVisible()
  const link = `${url}/?code=${supabase.resetCode()}`
  const other = await (await browser.newContext({ serviceWorkers: 'block' })).newPage()
  await other.goto(link)
  await expect(other.getByText('A reset link works only once, and only in the browser where you asked for it.')).toBeVisible()
  await other.context().close()
  await page.goto(link)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Set new password')
  await page.getByLabel('New password', { exact: true }).fill('third-password-3')
  await page.getByLabel('Repeat new password').fill('third-password-3')
  await page.getByRole('button', { name: 'Set new password' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard')
  await page.goto(`${url}/settings`)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, { ...OWNER, password: 'third-password-3' })
  await expect(page.getByRole('navigation', { name: 'Main menu' }).first()).toBeVisible()
})

test('the function built for Vercel serves the same data, to the owner only', async () => {
  const url = (await serve('tests/serve-vercel.ts', { NODE_ENV: 'production', VERCEL: '1' })).replace('localhost', '127.0.0.1')
  const { rows: [owner] } = await supabase.db.query<{ id: string; email: string }>('select id, email from auth.users where email = $1', [OWNER.email])
  const { rows: [stranger] } = await supabase.db.query<{ id: string; email: string }>('select id, email from auth.users where email = $1', [STRANGER.email])
  const get = (path: string, token?: string) => fetch(url + path, { headers: token ? { authorization: `Bearer ${token}` } : {} })
  const account = (x: typeof owner) => ({ ...x!, password: '' })
  expect((await get('/api/topics')).status).toBe(401)
  expect((await get('/api/topics', supabase.token(account(stranger)))).status).toBe(403)
  expect((await get('/api/topics', supabase.token(account(owner), { exp: 1000 }))).status).toBe(401)
  expect((await get('/api/topics', `${supabase.token(account(owner)).slice(0, -4)}AAAA`)).status).toBe(401)
  const topics = await get('/api/topics', supabase.token(account(owner)))
  expect(topics.status).toBe(200)
  expect(((await topics.json()) as { title: string }[]).map((t) => t.title)).toContain('Stored in Postgres')
  expect((await get('/mcp', supabase.token(account(owner)))).status).not.toBe(200) // a web session is not an assistant's token
  expect((await get('/api/cron')).status).toBe(401)
  expect((await get('/api/cron', env.CRON_SECRET)).status).toBe(200)
  expect((await get('/api/health')).status).toBe(200)
  const text = await (await get('/api/config')).text()
  for (const secret of [env.DATABASE_URL!, env.TOKEN_ENCRYPTION_KEY!, env.CRON_SECRET!]) expect(text).not.toContain(secret)
  const config = JSON.parse(readFileSync('.vercel/output/config.json', 'utf8')) as { routes: { src?: string; dest?: string }[] }
  const target = (path: string) => config.routes.find((r) => r.dest && new RegExp(r.src!.startsWith('^') ? r.src! : `^${r.src!}$`).test(path))?.dest
  expect(['/api/topics', '/mcp', '/oauth/token', '/.well-known/oauth-authorization-server', '/authorize', '/topics/new', '/'].map(target)).toEqual(['/api', '/api', '/api', '/api', '/index.html', '/index.html', '/index.html'])
})
