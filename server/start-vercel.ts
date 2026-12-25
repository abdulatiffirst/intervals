/** Vercel-only application bootstrap. Local PGlite is intentionally excluded from this entry. */
import { homedir } from 'node:os'
import { openPostgres } from './db/postgres.ts'
import { readEnv } from './env.ts'
import { createApp, type AppDeps } from './http/app.ts'
import { supabaseVerifier } from './http/auth.ts'

export function buildVercelApp(background: AppDeps['background']) {
  const env = readEnv(process.env, homedir())

  // Vercel must always use the configured Supabase/PostgreSQL database.
  // Never load the local PGlite driver in the serverless runtime.
  if (env.mode !== 'supabase') {
    throw new Error('Vercel requires Supabase configuration; local database mode is not supported.')
  }

  const db = env.supabase && env.problems.length === 0
    ? openPostgres(env.supabase.databaseUrl, env.supabase.databaseCa)
    : null
  const verify = env.supabase
    ? supabaseVerifier(env.supabase.url, env.supabase.publishableKey)
    : null

  return { env, app: createApp({ env, db, verify, localToken: null, background }) }
}
