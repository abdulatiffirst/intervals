/** Vercel entry. waitUntil keeps the calendar sync alive after the response. */
import { getRequestListener } from '@hono/node-server'
import { waitUntil } from '@vercel/functions'
import { buildVercelApp } from './start-vercel.ts'

process.env.VERCEL ??= '1' // Ensure production configuration is validated even if Vercel system variables are disabled.
const { app } = buildVercelApp((work) => waitUntil(work))
export default getRequestListener(app.fetch)
