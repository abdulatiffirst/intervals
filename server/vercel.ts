/** Vercel entry. waitUntil keeps the calendar sync alive after the response. */
import { getRequestListener } from '@hono/node-server'
import { waitUntil } from '@vercel/functions'
import { buildApp } from './start.ts'

process.env.VERCEL ??= '1' // Vercel sets it only if system variables are enabled for the project; without it a missing setting would not be reported
const { app } = await buildApp((work) => waitUntil(work))
export default getRequestListener(app.fetch)
