/** Runs once before the browser tests. */
import { existsSync } from 'node:fs'
import { template } from '../template.ts'

export default async function setup() {
  if (!existsSync('dist/client/index.html') || !existsSync('dist/server/node.mjs')) throw new Error('The browser tests use the production build. Run first: npm run build')
  process.env.E2E_TEMPLATE = await template()
}
