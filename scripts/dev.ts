/** Development: Vite, and behind it the API, which restarts when its code changes. */
import { spawn, type ChildProcess } from 'node:child_process'
import { watch } from 'node:fs'
import { createServer } from 'vite'
import { ALREADY_RUNNING } from '../server/lock.ts'

const vite = await createServer()
try {
  await vite.listen()
} catch (error) {
  console.error(`\n  ${(error as Error).message}\n  Another Intervals window is probably open. Close it, or use it at http://localhost:5173`)
  process.exit(1)
}
vite.printUrls()

let api: ChildProcess
let state: 'running' | 'restarting' | 'stopping' | 'crashed' = 'running'
const start = (open: string) => {
  state = 'running'
  // Closing the ipc channel asks the API to close its database and exit. That also happens if this process dies.
  api = spawn(process.execPath, ['server/node.ts'], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, INTERVALS_API_PORT: '8787', INTERVALS_OPEN: open },
  })
  api.once('exit', (code) => {
    if (state === 'stopping') process.exit(0)
    if (state === 'restarting') return start('')
    if (code === ALREADY_RUNNING) process.exit(1)
    state = 'crashed'
    console.error('The API stopped. It starts again when a file in server/ or shared/ changes.')
  })
}
start(process.env.INTERVALS_OPEN ?? '')

let timer: NodeJS.Timeout | undefined
for (const folder of ['server', 'shared']) {
  watch(folder, { recursive: true }, () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (state === 'crashed') return start('')
      if (state !== 'running') return
      state = 'restarting'
      console.log('  Code changed, restarting the API')
      if (api.connected) api.disconnect()
    }, 200)
  })
}

const stop = () => {
  if (state === 'crashed') process.exit(0)
  state = 'stopping'
  if (api.connected) api.disconnect()
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop)
