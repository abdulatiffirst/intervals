/** Creates or updates the database tables. Safe to run again: finished migrations are skipped. Run: npm run db:migrate */
import { join } from 'node:path'
import { applyMigrations, readMigrations } from '../server/db/migrations.ts'
import { connect, fail } from './database.ts'

const client = await connect()
try {
  const applied = await applyMigrations((s) => client.query(s), async (s, p) => (await client.query(s, p)).rows, readMigrations(join(import.meta.dirname, '..', 'supabase', 'migrations')))
  console.log(applied.length ? `Applied:\n${applied.map((m) => `  ${m}`).join('\n')}` : 'The database is already up to date.')
} catch (e) {
  fail((e as Error).message)
} finally {
  await client.end()
}
