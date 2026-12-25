import { createHash, randomBytes } from 'node:crypto'
import { dialog, expect, h1, test } from './fixtures.ts'
import type { LocalServer } from '../local-server.ts'

const mcp = (server: LocalServer, token: string, method: string, params: object = {}) => fetch(`${server.address}/mcp`, {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
})
const answer = async (r: Response) => { const text = await r.text(); return JSON.parse(text.startsWith('{') ? text : /^data: (.*)$/m.exec(text)![1]!) }

test('Google Calendar says what is missing instead of pretending to be connected', async ({ page, server }) => {
  await page.goto('/integrations')
  await expect(page.getByText('Not configured on the server. Missing: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, TOKEN_ENCRYPTION_KEY. See docs/GOOGLE_CALENDAR_SETUP.md.')).toBeVisible()
  await expect(page.getByText(`${server.url}/api/google/callback`)).toBeVisible()
  await expect(page.getByRole('button', { name: /Connect/ })).toHaveCount(0)
})

test('a personal token works at once, is shown once, and stops when revoked', async ({ page, server, addTopic, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await addTopic({ title: 'Seen by the assistant' })
  await page.goto('/integrations')
  await expect(page.getByText(`${server.url}/mcp`)).toBeVisible()
  await expect(page.getByText('No assistant is connected.')).toBeVisible()
  await page.getByRole('button', { name: 'Create token' }).click()
  await dialog(page).getByLabel('What is it for?').fill('My script')
  await dialog(page).getByRole('button', { name: 'Create token' }).click()
  const token = (await dialog(page).locator('code').textContent())!
  expect(token).toMatch(/^iv_pat_/)
  await dialog(page).getByRole('button', { name: 'Copy' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token)
  await dialog(page).getByRole('button', { name: 'Close' }).click()
  await expect(page.getByText('Token. Not used yet')).toBeVisible()
  expect(await page.content()).not.toContain(token)

  const found = await answer(await mcp(server, token, 'tools/call', { name: 'search_topics', arguments: { query: 'assistant' } }))
  expect(JSON.stringify(found.result)).toContain('Seen by the assistant')
  await page.reload()
  await expect(page.getByText(/^Token\. Used today/i)).toBeVisible()
  await page.getByRole('button', { name: 'Revoke' }).click()
  await dialog(page).getByRole('button', { name: 'Revoke' }).click()
  await expect(page.getByText('No assistant is connected.')).toBeVisible()
  expect((await mcp(server, token, 'tools/list')).status).toBe(401)
})

test('an assistant connects only after "Allow", and can then change topics', async ({ page, server, api }) => {
  const callback = 'http://localhost:7777/callback'
  await page.route(`${callback}**`, (route) => route.fulfill({ body: 'back in the assistant' }))
  const client = await (await fetch(`${server.address}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Test assistant', redirect_uris: [callback], token_endpoint_auth_method: 'none' }) })).json() as { client_id: string }
  const verifier = randomBytes(32).toString('base64url')
  const query = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: callback, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'xyz', scope: 'intervals', resource: `${server.url}/mcp` })

  await page.goto(`/authorize?${query}`)
  await expect(h1(page)).toHaveText('Connect an assistant')
  await expect(page.getByText('Test assistant wants to read and change everything in Intervals')).toBeVisible()
  await expect(page.getByText('After you allow it, you return to localhost:7777.')).toBeVisible()
  await page.getByRole('button', { name: 'Do not allow' }).click()
  await page.waitForURL(`${callback}**`)
  expect(new URL(page.url()).searchParams.get('error')).toBe('access_denied')
  expect((await api('GET', '/mcp')).body.connections).toEqual([])

  await page.goto(`/authorize?${query}`)
  await page.getByRole('button', { name: 'Allow', exact: true }).click()
  await page.waitForURL(`${callback}**`)
  const back = new URL(page.url()).searchParams
  expect([back.get('state'), back.get('iss')]).toEqual(['xyz', server.url])
  expect((await api('GET', '/mcp')).body.connections, 'allowing alone is not a connection').toEqual([])
  const exchange = await fetch(`${server.address}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code: back.get('code')!, redirect_uri: callback, client_id: client.client_id, code_verifier: verifier }) })
  expect(exchange.status).toBe(200)
  const { access_token } = await exchange.json() as { access_token: string }
  const created = await answer(await mcp(server, access_token, 'tools/call', { name: 'create_topic', arguments: { title: 'Written by an assistant', notes: ['one', 'two'] } }))
  expect(created.result.isError).toBeFalsy()
  await page.goto('/topics')
  await expect(page.getByRole('link', { name: 'Written by an assistant' })).toBeVisible()
  await page.goto('/integrations')
  await expect(page.getByText('Test assistant')).toBeVisible()
})

test.describe('a broken authorization request', () => {
  test.use({ expectedErrors: /status of 400/ })
  test('shares nothing', async ({ page }) => {
    await page.goto('/authorize?client_id=unknown&redirect_uri=https%3A%2F%2Fevil.example%2F&response_type=code')
    await expect(page.getByRole('alert')).toHaveText('This assistant is not registered. Remove the connection in the assistant and add it again.')
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
    await page.goto('/authorize')
    await expect(page.getByRole('alert')).toHaveText('This request is not valid, so nothing was shared.')
  })
})
