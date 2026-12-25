import { expect, it } from 'vitest'
import { FakeGoogle } from '../fake-google.ts'
import { setup } from '../helpers.ts'

it('subscribes on a public address and syncs when Google calls', async () => {
  const g = new FakeGoogle(() => s.time.at)
  const s = await setup({ google: true, appUrl: 'https://intervals.example', fetch: ((...a: Parameters<typeof fetch>) => g.fetch(...a)) as typeof fetch })
  const start = await s.call('POST', '/api/google/connect')
  expect(start.headers.get('set-cookie')).toMatch(/HttpOnly.*Secure.*SameSite=Lax/i)
  await s.call('GET', `/api/google/callback?code=c&state=${new URL(start.body.url).searchParams.get('state')}`, undefined, { cookie: start.headers.get('set-cookie')!.split(';')[0]! })
  await s.settle()
  const watch = g.requests.find((r) => r.path.endsWith('/watch'))!
  const { token, id: channel } = watch.body as { token: string; id: string }
  expect(watch.body.address).toBe('https://intervals.example/api/google/webhook')
  const t = (await s.call('POST', '/api/topics', { title: 'A' })).body
  await s.settle()
  g.move(g.eventFor('A').id, '2026-03-20T09:00:00Z')
  const hook = (tok: string) => s.app.request('/api/google/webhook', { method: 'POST', headers: { host: 'localhost', 'x-goog-channel-id': channel, 'x-goog-channel-token': tok, 'x-goog-resource-state': 'exists' } })
  expect((await hook('wrong')).status).toBe(404)
  expect((await hook(token)).status).toBe(204)
  await s.settle()
  expect((await s.call('GET', `/api/topics/${t.id}`)).body.schedule.nextReviewAt).toBe('2026-03-20T09:00:00.000Z')
  await s.close()
})
