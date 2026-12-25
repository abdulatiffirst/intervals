import pg from 'pg'
import { enterServer, enterUser, type Database, type Sql } from './database.ts'

export function poolConfig(databaseUrl: string, ca: string | null): pg.PoolConfig {
  const url = new URL(databaseUrl)
  url.searchParams.delete('sslmode') // TLS is configured here, not by the connection string
  const local = ['localhost', '127.0.0.1'].includes(url.hostname)
  return {
    connectionString: url.toString(),
    // Always encrypted. The server's identity is verified when DATABASE_CA_CERT is set
    // (Supabase signs with its own certificate authority; see docs/SUPABASE_SETUP.md).
    ssl: local ? false : ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10_000,
  }
}

export function openPostgres(databaseUrl: string, ca: string | null): Database {
  const pool = new pg.Pool({ ...poolConfig(databaseUrl, ca), max: 4, idleTimeoutMillis: 10_000 })
  pool.on('error', (error) => console.error('Idle database connection failed:', error.message))

  async function transaction<T>(enter: (sql: Sql) => Promise<void>, fn: (sql: Sql) => Promise<T>): Promise<T> {
    const client = await pool.connect()
    const sql: Sql = {
      query: async <R>(text: string, params?: unknown[]) => (await client.query(text, params)).rows as R[],
    }
    let broken: Error | undefined
    try {
      await client.query('begin')
      await enter(sql)
      const result = await fn(sql)
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback').catch((e: Error) => { broken = e })
      throw error
    } finally {
      client.release(broken)
    }
  }

  return {
    asUser: (userId, fn) => transaction((sql) => enterUser(sql, userId), fn),
    asServer: (fn) => transaction(enterServer, fn),
    close: () => pool.end(),
  }
}
