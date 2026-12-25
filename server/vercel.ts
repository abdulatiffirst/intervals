/** Vercel entry. waitUntil keeps the calendar sync alive after the response. */
import { getRequestListener } from '@hono/node-server'
import { waitUntil } from '@vercel/functions'
import { buildApp } from './start.ts'

const { app } = await buildApp((work) => waitUntil(work))
export default getRequestListener(app.fetch)
