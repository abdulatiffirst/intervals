import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Migration { version: string; name: string; sql: string }

export function readMigrations(dir: string): Migration[] {
  return readdirSync(dir)
    .filter((f) => /^\d+_.+\.sql$/.test(f))
    .sort()
    .map((f) => ({ version: f.split('_')[0]!, name: f.replace(/^\d+_|\.sql$/g, ''), sql: readFileSync(join(dir, f), 'utf8') }))
}

/** Same bookkeeping table as the Supabase CLI, so both tools agree on what has run. */
export const HISTORY_SQL = `
  create schema if not exists supabase_migrations;
  create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);`

export async function applyMigrations(
  exec: (sql: string) => Promise<unknown>,
  query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>,
  migrations: Migration[],
): Promise<string[]> {
  await exec(HISTORY_SQL)
  const done = new Set((await query('select version from supabase_migrations.schema_migrations')).map((r) => r.version))
  const applied: string[] = []
  for (const m of migrations) {
    if (done.has(m.version)) continue
    await exec('begin')
    try {
      // Two runs at once: the second waits here and then finds the work done.
      await query('select pg_advisory_xact_lock(721170, 2)')
      if ((await query('select 1 from supabase_migrations.schema_migrations where version = $1', [m.version])).length > 0) { await exec('rollback'); continue }
      await exec(m.sql)
      await query('insert into supabase_migrations.schema_migrations (version, name) values ($1, $2)', [m.version, m.name])
      await exec('commit')
    } catch (error) {
      await exec('rollback')
      throw new Error(`Migration ${m.version}_${m.name} failed and was rolled back: ${(error as Error).message}`, { cause: error })
    }
    applied.push(`${m.version}_${m.name}`)
  }
  return applied
}
