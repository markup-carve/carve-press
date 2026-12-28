import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { withLock } from '../src/lock.js'

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof fs>()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})

const { readFile, writeFile } = await vi.importActual<typeof fs>('node:fs/promises')
const HOURS_AGO = new Date(Date.now() - 7_200_000)

let dir: string
let lock: string

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'cp-lock-'))
  lock = join(dir, 'lock')
})

afterEach(async () => {
  vi.mocked(fs.readFile).mockReset()
  await fs.rm(dir, { recursive: true, force: true })
})

/** Waits for a lock that `live` owns from the first read on, and says whether it was ever missing before its owner let it go. */
async function waitFor(live: string, replaced: 'before' | 'after'): Promise<boolean> {
  let isLive = false
  let wasMissing = false
  const replace = async () => {
    isLive = true
    await writeFile(lock, live)
  }
  vi.mocked(fs.readFile).mockImplementation((async (path: string, encoding: 'utf8') => {
    if (isLive) wasMissing ||= !existsSync(lock)
    else if (replaced === 'before') await replace()
    const content = await readFile(path, encoding)
    if (!isLive) await replace()
    return content
  }) as typeof fs.readFile)
  let isDone = false
  const waiting = withLock(lock, async () => {
    isDone = true
  })
  await new Promise((done) => setTimeout(done, 200))
  const wasLeftAlone = !isDone && !wasMissing && (await readFile(lock, 'utf8')) === live
  await fs.rm(lock, { force: true })
  await waiting
  return wasLeftAlone
}

describe('withLock', () => {
  it('leaves the lock alone that another build took over in the meantime', async () => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    await writeFile(lock, `${hostname()}\n${gone}\ndead`)
    expect(await waitFor(`${hostname()}\n${process.pid}\nlive`, 'after')).toBe(true)
    expect(await fs.readdir(dir)).toEqual([])
  })

  it('does not take the age of an old lock for that of the one after it', async () => {
    await writeFile(lock, 'elsewhere\n1\nold')
    await fs.utimes(lock, HOURS_AGO, HOURS_AGO)
    expect(await waitFor('elsewhere\n2\nnew', 'before')).toBe(true)
  })

  it('leaves a new lock alone that is still empty like the old one', async () => {
    await writeFile(lock, '')
    await fs.utimes(lock, HOURS_AGO, HOURS_AGO)
    expect(await waitFor('', 'after')).toBe(true)
  })
})
