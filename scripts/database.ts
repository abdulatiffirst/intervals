/** Shared by the database scripts: loads .env and opens one connection. */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import pg from 'pg'
import { poolConfig } from '../server/db/postgres.ts'
import { readEnv } from '../server/env.ts'

export async function connect(): Promise<pg.Client> {
  if (existsSync('.env')) process.loadEnvFile('.env')
  const url = process.env.DATABASE_URL?.trim()
  if (!url) fail('DATABASE_URL is missing. Copy .env.example to .env and fill it in (docs/SUPABASE_SETUP.md).')
  const { problems } = readEnv(process.env, homedir())
  const bad = problems.find((p) => p.startsWith('DATABASE_URL'))
  if (bad) fail(bad)
  const client = new pg.Client(poolConfig(url, process.env.DATABASE_CA_CERT?.trim().replaceAll('\\n', '\n') || null))
  try { await client.connect() } catch (e) { fail(`The database could not be reached at ${new URL(url).host}: ${(e as Error).message}`) }
  return client
}
export function fail(message: string): never {
  console.error(`\n  ${message}\n`)
  process.exit(1)
}
