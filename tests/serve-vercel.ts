/** Runs the function that would be uploaded to Vercel under a plain HTTP server, for tests. */
import { createServer } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const { default: handler } = await import(pathToFileURL(join(process.cwd(), '.vercel/output/functions/api.func/index.mjs')).href) as { default: Parameters<typeof createServer>[1] & {} }
createServer(handler).listen(Number(process.env.PORT), '127.0.0.1')
