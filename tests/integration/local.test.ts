import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lockFolder } from '../../server/lock.ts'
import { newDatabase } from '../helpers.ts'
import { signIn, startServer } from '../local-server.ts'

let dir: string
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'intervals-test-')) })
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

describe('the database on this computer', () => {
  it('keeps every confirmed change when the program is killed in the middle of writing', async () => {
    const data = join(dir, 'killed')
    mkdirSync(data)
    await (await newDatabase(join(data, 'database'))).close()
    const confirmed = new Set<string>()
    let server = await startServer('server/node.ts', data)
    let call = await signIn(server)
    for (let round = 0; round < 2; round++) {
      let writing = true
      const writers = [1, 2, 3].map(async (n) => {
        for (let i = 0; writing; i++) {
          const title = `${round}-${n}-${i}`
          const r = await call('POST', '/topics', { title, notes: ['x'.repeat(2000)], onFull: 'next' }).catch(() => null)
          if (r?.status === 201) confirmed.add(title)
        }
      })
      const enough = confirmed.size + 6
      while (confirmed.size < enough) await new Promise((r) => setTimeout(r, 20))
      await server.kill()
      writing = false
      await Promise.all(writers)
      server = await startServer('server/node.ts', data)
      call = await signIn(server)
      const { body: topics } = await call('GET', '/topics')
      const stored = new Map((topics as any[]).map((t) => [t.title, t]))
      for (const title of confirmed) expect(stored.get(title), title).toMatchObject({ notes: [{ content: 'x'.repeat(2000) }] })
    }
    // A second program must not open the same data.
    await expect(startServer('server/node.ts', data)).rejects.toThrow(/Another Intervals process is using/)
    await server.stop()
    expect(server.child.exitCode).toBe(0)
  }, 120_000)

  it('is locked for one program, and free again afterwards', async () => {
    const unlock = await lockFolder(dir)
    await expect(lockFolder(dir)).rejects.toThrow(/Another Intervals process/)
    unlock()
    await new Promise((r) => setTimeout(r, 100))
    ;(await lockFolder(dir))()
  })
})
