import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { openLocalDatabase } from '../../server/db/pglite.ts'
import { migrations } from '../template.ts'

const dir = mkdtempSync(join(tmpdir(), 'intervals-test-'))
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

it('creates the local database on the first start, also when an earlier first start was interrupted', async () => {
  const database = join(dir, 'fresh')
  mkdirSync(`${database}.new`)
  writeFileSync(join(`${database}.new`, 'PG_VERSION'), '1') // what a killed first start leaves behind
  const db = await openLocalDatabase(database, migrations)
  expect((await db.raw.query('select * from intervals.settings')).rows).toHaveLength(1)
  await db.close()
  expect(existsSync(`${database}.new`)).toBe(false)
}, 90_000)
