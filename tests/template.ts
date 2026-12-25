/**
 * One empty database with all migrations applied, which tests copy instead of
 * creating their own (that takes ten seconds). It is kept in the temporary
 * folder and made again when a migration or the database version changes.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'
import { openPglite } from '../server/db/pglite.ts'
import { readMigrations } from '../server/db/migrations.ts'

const root = join(import.meta.dirname, '..')
export const migrations = readMigrations(join(root, 'supabase', 'migrations'))

export async function template(): Promise<string> {
  const version = createHash('sha256').update(JSON.stringify(migrations))
  for (const file of ['server/db/pglite.ts', 'server/db/migrations.ts', 'node_modules/@electric-sql/pglite/package.json']) version.update(readFileSync(join(root, file)))
  const file = join(tmpdir(), `intervals-test-database-${version.digest('hex').slice(0, 16)}.tgz`)
  if (!existsSync(file)) {
    const db = await openPglite(undefined, migrations)
    writeFileSync(`${file}.${process.pid}`, Buffer.from(await (await db.raw.dumpDataDir('gzip')).arrayBuffer()))
    renameSync(`${file}.${process.pid}`, file)
    await db.close()
  }
  return file
}
export const readTemplate = (file: string) => new Blob([readFileSync(file)], { type: 'application/x-gzip' })

declare module 'vitest' { export interface ProvidedContext { template: string } }
export default async function ({ provide }: TestProject) { provide('template', await template()) }
