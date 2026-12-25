/**
 * Only one process may use the local database: a second one would damage it.
 * The lock is a named pipe (a socket file outside Windows), so the operating
 * system releases it even if the process is killed.
 */
import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import { connect, createServer } from 'node:net'
import { join, resolve } from 'node:path'

export class AlreadyRunning extends Error {}
/** Exit code for that case. */
export const ALREADY_RUNNING = 3

export async function lockFolder(dir: string): Promise<() => void> {
  const id = createHash('sha256').update(resolve(dir).toLowerCase()).digest('hex').slice(0, 16)
  const path = process.platform === 'win32' ? `\\\\.\\pipe\\intervals-${id}` : join(dir, 'lock.sock')
  for (let attempt = 0; ; attempt++) {
    const server = createServer((socket) => socket.end())
    const error = await new Promise<NodeJS.ErrnoException | null>((done) => {
      server.once('error', done)
      server.listen(path, () => done(null))
    })
    if (!error) { server.unref(); return () => { server.close() } }
    if (error.code !== 'EADDRINUSE' || attempt > 0) throw error
    const alive = await new Promise<boolean>((done) => {
      const probe = connect(path, () => { probe.destroy(); done(true) })
      probe.once('error', () => done(false))
    })
    if (alive) throw new AlreadyRunning(`Another Intervals process is using ${dir}. Close it first.`)
    rmSync(path, { force: true }) // left behind by a process that was killed
  }
}
