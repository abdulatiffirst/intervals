/** Builds the application from environment variables. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomToken } from './crypto.ts'
import { openPostgres } from './db/postgres.ts'
import { readEnv, type Env } from './env.ts'
import { createApp, type AppDeps } from './http/app.ts'
import { LOCAL_USER_ID, localVerifier, supabaseVerifier } from './http/auth.ts'

export async function buildApp(background: AppDeps['background'], migrationsDir?: string): Promise<{ app: ReturnType<typeof createApp>; env: Env }> {
  const env = readEnv(process.env, homedir())
  if (env.mode === 'local') {
    if (!migrationsDir) throw new Error('Local mode needs the migrations folder.')
    // Loaded only here, so the embedded database is never part of the Vercel bundle.
    const { openPglite, setLocalOwner } = await import('./db/pglite.ts')
    const { readMigrations } = await import('./db/migrations.ts')
    mkdirSync(env.localDataDir, { recursive: true })
    const db = await openPglite(join(env.localDataDir, 'database'), readMigrations(migrationsDir))
    await setLocalOwner(db, LOCAL_USER_ID)
    const file = join(env.localDataDir, 'session-token')
    if (!existsSync(file)) writeFileSync(file, randomToken(), { mode: 0o600 })
    const localToken = readFileSync(file, 'utf8').trim()
    const close = () => { void db.close().finally(() => process.exit(0)) }
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
    return { env, app: createApp({ env, db, verify: localVerifier(localToken), localToken, background }) }
  }
  const db = env.supabase && env.problems.length === 0 ? openPostgres(env.supabase.databaseUrl, env.supabase.databaseCa) : null
  const verify = env.supabase ? supabaseVerifier(env.supabase.url, env.supabase.publishableKey) : null
  return { env, app: createApp({ env, db, verify, localToken: null, background }) }
}
