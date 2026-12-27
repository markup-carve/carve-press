import { readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'

const WAIT_MS = 10_000

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Left by a process that ended without removing it. The minute covers a holder in another container, whose id means nothing here. */
async function isAbandoned(lock: string): Promise<boolean> {
  try {
    const age = Date.now() - (await stat(lock)).mtimeMs
    return age > 3_600_000 || (age > 60_000 && !isRunning(Number(await readFile(lock, 'utf8'))))
  } catch {
    return false
  }
}

/** Runs `action` while nothing else, in this process or another, holds the file `lock`. Throws when that takes too long. */
export async function withLock<T>(lock: string, action: () => Promise<T>): Promise<T> {
  const end = Date.now() + WAIT_MS
  for (;;) {
    try {
      await writeFile(lock, String(process.pid), { flag: 'wx' })
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    if (await isAbandoned(lock)) await unlink(lock)
    else if (Date.now() > end) throw new Error(`another build holds ${lock}`)
    else await sleep(20)
  }
  try {
    return await action()
  } finally {
    await unlink(lock)
  }
}
