/** One small database interface with two drivers: node-postgres (Supabase) and PGlite (local mode and tests). */

export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>
}

export interface Database {
  /**
   * Run a transaction as the signed-in person. The connection drops to the
   * `authenticated` role with that person's id, so Row Level Security applies to
   * every statement the server runs on their behalf.
   */
  asUser<T>(userId: string, fn: (sql: Sql) => Promise<T>): Promise<T>
  /** Run a transaction with the server's own role: tokens, OAuth and the owner record only. */
  asServer<T>(fn: (sql: Sql) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export async function enterUser(sql: Sql, userId: string): Promise<void> {
  await sql.query(
    `select set_config('search_path', 'intervals, public', true),
            set_config('request.jwt.claims', $1, true),
            set_config('request.jwt.claim.sub', $2, true),
            set_config('role', 'authenticated', true)`,
    [JSON.stringify({ sub: userId, role: 'authenticated' }), userId],
  )
}

export async function enterServer(sql: Sql): Promise<void> {
  await sql.query(`select set_config('search_path', 'intervals, public', true)`)
}

/** Serialises every change to the schedule, so two requests can never both take a day's last slot. */
export async function lockSchedule(sql: Sql): Promise<void> {
  await sql.query('select pg_advisory_xact_lock(721170, 1)')
}
