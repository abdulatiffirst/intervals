import type { Database } from '../db/database.ts'

/** Everything a service needs. The web API and the MCP server build the same one. */
export interface Ctx {
  db: Database
  userId: string
  appUrl: string
  now: () => Date
}
