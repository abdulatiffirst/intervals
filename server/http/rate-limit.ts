import type { Database } from '../db/database.ts'
import { AppError } from '../errors.ts'

/** Fixed-window limit kept in the database, so it also holds across serverless instances. */
export async function rateLimit(db: Database, bucket: string, max: number, windowSeconds: number): Promise<void> {
  const hits = await db.asServer(async (sql) => {
    const [row] = await sql.query<{ hits: number }>(
      `insert into rate_limits as r (bucket, window_start, hits) values ($1, now(), 1)
       on conflict (bucket) do update set
         hits = case when r.window_start < now() - make_interval(secs => $2) then 1 else r.hits + 1 end,
         window_start = case when r.window_start < now() - make_interval(secs => $2) then now() else r.window_start end
       returning hits`, [bucket, windowSeconds])
    return row!.hits
  })
  if (hits > max) throw new AppError(429, 'rate_limited', 'Too many requests. Try again later.')
}
