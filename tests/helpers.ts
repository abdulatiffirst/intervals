import { randomBytes, randomUUID } from 'node:crypto'
import { inject } from 'vitest'
import { openPglite, setLocalOwner, type LocalDatabase } from '../server/db/pglite.ts'
import { readEnv } from '../server/env.ts'
import { createApp } from '../server/http/app.ts'
import { LOCAL_USER_ID, localVerifier } from '../server/http/auth.ts'
import type { Ctx } from '../server/services/context.ts'
import { migrations, readTemplate } from './template.ts'

export const OWNER = LOCAL_USER_ID
export const TOKEN = 'test-owner-token'
export const APP_URL = 'http://localhost:5173'

/** A new database in memory with all migrations applied. */
export const newDatabase = (folder?: string) => openPglite(folder, migrations, readTemplate(inject('template')))

export interface Clock { at: Date; set(iso: string): void; plusDays(n: number): void }
export function clock(iso: string): Clock {
  return {
    at: new Date(iso),
    set(next) { this.at = new Date(next) },
    plusDays(n) { this.at = new Date(this.at.getTime() + n * 86_400_000) },
  }
}

export async function setup(options: { fetch?: typeof fetch; google?: boolean; appUrl?: string; start?: string; db?: LocalDatabase } = {}) {
  const db: LocalDatabase = options.db ?? (await newDatabase())
  await setLocalOwner(db, OWNER)
  const time = clock(options.start ?? '2026-03-02T08:00:00Z') // a Monday
  const appUrl = options.appUrl ?? APP_URL
  const env = readEnv({
    APP_URL: appUrl, CRON_SECRET: 'cron',
    ...(options.google ? { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64') } : {}),
  }, '/nowhere')
  const pending: Promise<unknown>[] = []
  const app = createApp({
    env, db, verify: localVerifier(TOKEN), localToken: TOKEN, now: () => time.at,
    background: (work) => { pending.push(work) }, fetch: options.fetch,
  })
  const ctx: Ctx = { db, userId: OWNER, appUrl, now: () => time.at }
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await app.request(path, {
      method,
      headers: { host: 'localhost', authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, headers: response.headers, body: (text && /json/.test(response.headers.get('content-type') ?? '') ? JSON.parse(text) : text) as any }
  }
  /** Wait for work that runs after a response. */
  const settle = async () => { while (pending.length) await pending.shift() }
  return { db, env, app, ctx, time, call, settle, close: async () => { await settle(); await db.close() } }
}
export type Setup = Awaited<ReturnType<typeof setup>>

/** Back to the state right after the migrations. Much faster than a new database. */
export async function resetDatabase(db: LocalDatabase): Promise<void> {
  await db.raw.exec(`truncate intervals.topics, intervals.categories, intervals.tags, intervals.calendar_events, intervals.sync_logs, intervals.settings,
      intervals.google_integration, intervals.google_oauth_states, intervals.mcp_clients, intervals.mcp_grants, intervals.rate_limits cascade;
    insert into intervals.settings default values; insert into intervals.google_integration default values;`)
}

export const review = (topicId: string, grade: number, extra: object = {}) => ({ operationId: randomUUID(), topicId, grade, ...extra })
