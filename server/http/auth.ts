import { createClient } from '@supabase/supabase-js'
import type { Database } from '../db/database.ts'
import { safeEqual } from '../crypto.ts'
import { AppError } from '../errors.ts'

/** Turns a bearer token into a user id, or null if the token is not valid. */
export type VerifyToken = (token: string) => Promise<string | null>

export function supabaseVerifier(url: string, publishableKey: string): VerifyToken {
  const client = createClient(url, publishableKey, { auth: { persistSession: false, autoRefreshToken: false } })
  return async (token) => {
    // Checks the signature against the project's keys (or asks Supabase, for older projects).
    const { data, error } = await client.auth.getClaims(token)
    if (error || !data) return null
    const { sub, role, is_anonymous: anonymous } = data.claims
    return role === 'authenticated' && !anonymous ? sub : null
  }
}

export const LOCAL_USER_ID = '00000000-0000-4000-8000-000000000001'

export const localVerifier = (secret: string): VerifyToken => async (token) => (safeEqual(token, secret) ? LOCAL_USER_ID : null)

export async function isOwner(db: Database, userId: string): Promise<boolean> {
  return db.asServer(async (sql) => (await sql.query('select 1 from app_owner where user_id = $1::uuid', [userId])).length > 0)
}

export function bearer(header: string | undefined | null): string | null {
  return /^Bearer ([\w.~+/=-]+)$/i.exec(header ?? '')?.[1] ?? null
}

export async function requireOwner(db: Database, verify: VerifyToken, header: string | undefined): Promise<string> {
  const token = bearer(header)
  const userId = token ? await verify(token) : null
  if (!userId) throw new AppError(401, 'unauthorized', 'Sign in to continue.')
  if (!(await isOwner(db, userId))) throw new AppError(403, 'not_owner', 'This account is not the owner of this installation.')
  return userId
}

/** The owner's id, for work that starts without a browser (cron, webhooks). */
export function ownerId(db: Database): Promise<string | null> {
  return db.asServer(async (sql) => (await sql.query<{ user_id: string }>('select user_id from app_owner'))[0]?.user_id ?? null)
}
