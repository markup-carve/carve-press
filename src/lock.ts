import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readFile, unlink, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { BuildError } from './errors.js'

const WAIT_MS = 20_000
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
    if (!(await lstat(lock)).isFile()) return undefined
    const owner = await readFile(lock, 'utf8')
    const [host, pid] = owner.split('\n')
    // A process id says nothing about another machine or container. The age is read after the content, so that a new lock never counts as old.
    const isGone = host === hostname() ? /^\d+$/.test(pid ?? '') && !isRunning(Number(pid)) : Date.now() - (await lstat(lock)).mtimeMs > HOUR_MS
    return isGone ? owner : undefined
  } catch {
    return undefined
  }
}

const takeoverFile = (lock: string): string => `${lock}.takeover`

/**
 * Deletes the lock of `owner`, a process that is gone; false while another waiter is at it. Only the holder of
 * a second file may delete, so nobody deletes a lock that a new owner made after the check.
 */
async function takeAway(lock: string, owner: string): Promise<boolean> {
  const takeover = takeoverFile(lock)
  try {
    await writeFile(takeover, '', { flag: 'wx' })
  } catch (error) {
    if (isError(error, 'EEXIST')) return false
    throw error
  }
  try {
    // Judged again, since a new lock is empty at first, as an old one can be.
    if ((await abandoned(lock)) === owner) await unlink(lock)
  } finally {
    await unlink(takeover)
  }
  return true
}

/** Runs `action` while nothing else, in this process or another, holds the file `lock`; throws a `BuildError` when that takes too long. */
export async function withLock<T>(lock: string, action: () => Promise<T>, waitMs = WAIT_MS): Promise<T> {
  const end = Date.now() + waitMs
  for (;;) {
    try {
      await writeFile(lock, `${hostname()}\n${process.pid}\n${randomUUID()}`, { flag: 'wx' })
      break
    } catch (error) {
      if (!isError(error, 'EEXIST')) throw error
    }
    const owner = await abandoned(lock)
    if (owner !== undefined && (await takeAway(lock, owner))) continue
    if (Date.now() > end) {
      const files = existsSync(takeoverFile(lock)) ? `${lock} and ${takeoverFile(lock)}` : lock
      throw new BuildError('another build holds the list of written files', [`delete ${files} if none is running`])
    }
    await sleep(20)
  }
  try {
    return await action()
  } finally {
    await unlink(lock)
  }
}
