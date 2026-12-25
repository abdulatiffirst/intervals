/** Embedded Postgres for local mode and tests. It runs the same migrations as Supabase. */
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

export async function openPglite(dataDir: string | undefined, migrations: Migration[]): Promise<LocalDatabase> {
  const raw = await PGlite.create(dataDir)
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

export async function setLocalOwner(db: LocalDatabase, userId: string): Promise<void> {
  await db.raw.query('insert into auth.users (id, email) values ($1, $2) on conflict do nothing', [userId, 'owner@local'])
  await db.raw.query('insert into intervals.app_owner (user_id) values ($1) on conflict do nothing', [userId])
}
