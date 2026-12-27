import { randomUUID } from 'node:crypto'
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { BuildError } from './errors.js'

const WAIT_MS = 10_000
const HOUR_MS = 3_600_000

const isError = (error: unknown, code: string): boolean => (error as NodeJS.ErrnoException).code === code

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !isError(error, 'ESRCH')
  }
}

/** The content of a lock whose process is gone; undefined for any other. */
async function abandoned(lock: string): Promise<string | undefined> {
  try {
    const stats = await lstat(lock)
    if (!stats.isFile()) return undefined
    const owner = await readFile(lock, 'utf8')
    const [host, pid] = owner.split('\n')
    // A process id says nothing about another machine or container.
    const isGone = host === hostname() ? /^\d+$/.test(pid ?? '') && !isRunning(Number(pid)) : Date.now() - stats.mtimeMs > HOUR_MS
    return isGone ? owner : undefined
  } catch {
    return undefined
  }
}

/** Moves the lock away, which only one of several waiters can do, and puts it back if a new owner has it by now. */
async function takeAway(lock: string, owner: string): Promise<void> {
  const moved = `${lock}.${randomUUID()}`
  try {
    await rename(lock, moved)
  } catch (error) {
    if (isError(error, 'ENOENT')) return
    throw error
  }
  if ((await readFile(moved, 'utf8')) === owner) await unlink(moved)
  else await rename(moved, lock)
}

/** Runs `action` while nothing else, in this process or another, holds the file `lock`; throws a `BuildError` when that takes too long. */
export async function withLock<T>(lock: string, action: () => Promise<T>): Promise<T> {
  const end = Date.now() + WAIT_MS
  for (;;) {
    try {
      await writeFile(lock, `${hostname()}\n${process.pid}\n${randomUUID()}`, { flag: 'wx' })
      break
    } catch (error) {
      if (!isError(error, 'EEXIST')) throw error
    }
    const owner = await abandoned(lock)
    if (owner !== undefined) await takeAway(lock, owner)
    else if (Date.now() > end) throw new BuildError('another build holds the list of written files', [`delete ${lock} if none is running`])
    else await sleep(20)
  }
  try {
    return await action()
  } finally {
    await unlink(lock)
  }
}
