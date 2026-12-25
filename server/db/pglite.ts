/** Embedded Postgres for local mode and tests. It runs the same migrations as Supabase. */
import { existsSync, renameSync, rmSync } from 'node:fs'
import { PGlite, type Transaction } from '@electric-sql/pglite'
import { enterServer, enterUser, type Database, type Sql } from './database.ts'
import { applyMigrations, type Migration } from './migrations.ts'

/** The parts of a Supabase database that the migrations rely on. */
const SUPABASE_PRELUDE = `
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  end $$;
  create schema if not exists auth;
  grant usage on schema auth to anon, authenticated;
  create table if not exists auth.users (id uuid primary key, email text);
  create or replace function auth.uid() returns uuid language sql stable as
    $f$ select nullif(coalesce(current_setting('request.jwt.claim.sub', true), current_setting('request.jwt.claims', true)::jsonb ->> 'sub'), '')::uuid $f$;`

export interface LocalDatabase extends Database { raw: PGlite }

/** Without a folder the database lives in memory. `copyOf` starts it from a dump instead of from nothing. */
export async function openPglite(dataDir: string | undefined, migrations: Migration[], copyOf?: Blob): Promise<LocalDatabase> {
  const raw = await PGlite.create(dataDir, { loadDataDir: copyOf })
  await raw.exec(SUPABASE_PRELUDE)
  await applyMigrations((s) => raw.exec(s), async (s, p) => (await raw.query<Record<string, unknown>>(s, p)).rows, migrations)
  const wrap = (tx: Transaction): Sql => ({
    query: async <R>(text: string, params?: unknown[]) => (await tx.query<R>(text, params)).rows,
  })
  return {
    raw,
    asUser: (userId, fn) => raw.transaction(async (tx) => { const sql = wrap(tx); await enterUser(sql, userId); return fn(sql) }),
    asServer: (fn) => raw.transaction(async (tx) => { const sql = wrap(tx); await enterServer(sql); return fn(sql) }),
    close: () => raw.close(),
  }
}

/**
 * The database in a folder, created if it does not exist. A new one is finished
 * under another name first: closing the window halfway must not leave a broken one.
 */
export async function openLocalDatabase(dir: string, migrations: Migration[]): Promise<LocalDatabase> {
  if (!existsSync(dir)) {
    console.log('  Creating the local database. The first start can take half a minute.')
    const draft = `${dir}.new`
    rmSync(draft, { recursive: true, force: true, maxRetries: 5 })
    await (await openPglite(draft, migrations)).close()
    for (let attempt = 0; ; attempt++) {
      try { renameSync(draft, dir); break } catch (error) {
        if (attempt === 50) throw error // until then: a virus scanner may still be reading the new files
        await new Promise((r) => setTimeout(r, 100))
      }
    }
  }
  return openPglite(dir, migrations)
}

export async function setLocalOwner(db: LocalDatabase, userId: string): Promise<void> {
  await db.raw.query('insert into auth.users (id, email) values ($1, $2) on conflict do nothing', [userId, 'owner@local'])
  await db.raw.query('insert into intervals.app_owner (user_id) values ($1) on conflict do nothing', [userId])
}
