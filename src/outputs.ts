import { createHash } from 'node:crypto'
import { createReadStream, lstatSync, statSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { sha256 } from './render-cache.js'

const FORMAT = 1

async function contentHash(path: string): Promise<string | undefined> {
  try {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
    return hash.digest('hex')
  } catch {
    return undefined
  }
}

async function realOrSelf(path: string): Promise<string> {
  return realpath(path).catch(() => path)
}

/** The slash-separated path of `path` below `dir`; undefined for `dir` itself and anything outside. */
function pathBelow(dir: string, path: string): string | undefined {
  const below = relative(dir, path)
  if (below === '' || below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below)) return undefined
  return below.split(sep).join('/')
}

/** The list of an output folder, by its real path, which is known once the folder exists. */
async function listFile(root: string, outDir: string): Promise<string> {
  const name = sha256(await realOrSelf(outDir)).slice(0, 16)
  return resolve(root, `node_modules/.cache/carve-press/output-${name}.json`)
}

/** A list that is missing or damaged in any place counts as empty, so nothing is removed. */
async function readList(file: string, outDir: string): Promise<Map<string, string>> {
  try {
    const stored = JSON.parse(await readFile(file, 'utf8')) as { format?: unknown; files?: unknown } | null
    if (stored?.format !== FORMAT || typeof stored.files !== 'object' || stored.files === null) return new Map()
    const files = Object.entries(stored.files)
    const valid = files.every(([path, hash]) => typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) && pathBelow(outDir, resolve(outDir, path)) === path)
    return valid ? new Map(files as [string, string][]) : new Map()
  } catch {
    return new Map()
  }
}

/** Names the file a path leads to, also through a link or in another spelling. */
function identity(path: string): string | undefined {
  try {
    const { dev, ino } = statSync(path, { bigint: true })
    return `${dev}:${ino}`
  } catch {
    return undefined
  }
}

/** Changes with every write to the file, whatever the content. */
function stamp(path: string): string | undefined {
  try {
    const { dev, ino, ctimeNs } = lstatSync(path, { bigint: true })
    return `${dev}:${ino}:${ctimeNs}`
  } catch {
    return undefined
  }
}

/**
 * The files a build writes. The list is kept between builds with a hash of each
 * file, so that a later build can remove what it no longer writes. A file that
 * is not listed or that changed since is never removed.
 */
export class OutputFiles {
  private readonly written = new Map<string, string | undefined>()

  private constructor(
    private readonly outDir: string,
    /** The project folder, or undefined when no list is kept. */
    private readonly root: string | undefined,
    private readonly previous: Map<string, string>,
    private readonly stamps: Map<string, string | undefined> = new Map(),
  ) {}

  /** `tracked: false` neither reads nor writes the list. */
  static async load(opts: { root: string; outDir: string; inputs: string[]; tracked: boolean }): Promise<OutputFiles> {
    const outDir = await realOrSelf(opts.outDir)
    const inputs = await Promise.all([opts.root, ...opts.inputs].map(realOrSelf))
    // Where the output folder holds sources, a listed file can have become one.
    const mixed = inputs.some((input) => input === outDir || pathBelow(outDir, input) !== undefined)
    if (!opts.tracked || mixed) return new OutputFiles(opts.outDir, undefined, new Map())
    const previous = await readList(await listFile(opts.root, opts.outDir), opts.outDir)
    const stamps = new Map<string, string | undefined>()
    for (const below of previous.keys()) stamps.set(below, stamp(resolve(opts.outDir, below)))
    return new OutputFiles(opts.outDir, opts.root, previous, stamps)
  }

  /** Lists a file right after this build wrote or changed it; `path` is absolute. */
  add(path: string): void {
    const below = pathBelow(this.outDir, path)
    if (below !== undefined) this.written.set(below, stamp(path))
  }

  /** Whether this build wrote the file. */
  has(path: string): boolean {
    return this.written.has(pathBelow(this.outDir, path) ?? '')
  }

  /** Whether an earlier build wrote the file and nothing changed it since. */
  async isUnchanged(path: string): Promise<boolean> {
    const below = pathBelow(this.outDir, path)
    const hash = below === undefined ? undefined : this.previous.get(below)
    if (hash === undefined) return false
    // A site extension may have written the same content during this build.
    const before = this.stamps.get(below!)
    if (before === undefined || before !== stamp(path)) return false
    try {
      // A link on the way would lead to a file elsewhere.
      if ((await realpath(dirname(path))) !== dirname(resolve(await realpath(this.outDir), below!))) return false
      if (!(await lstat(path)).isFile()) return false
    } catch {
      return false
    }
    return (await contentHash(path)) === hash
  }

  /** Removes what earlier builds wrote and this one did not, then stores the new list. Call it once, after a successful build. */
  async finish(): Promise<{ removed: string[]; error?: Error }> {
    const removed: string[] = []
    if (this.root === undefined) return { removed }
    const files = await this.writtenHashes()
    let current: Set<string | undefined> | undefined
    for (const [below, hash] of this.previous) {
      const path = resolve(this.outDir, below)
      if (this.written.has(below) || !(await this.isUnchanged(path))) continue
      // A file of this build can lead to it: a link, or another spelling where the file system ignores case.
      current ??= new Set([...this.written.keys()].map((name) => identity(resolve(this.outDir, name))))
      if (current.has(identity(path))) continue
      try {
        await unlink(path)
        removed.push(below)
      } catch {
        // Still listed, so the next build tries again.
        files.set(below, hash)
      }
    }
    const error = await this.store(files)
    return error === undefined ? { removed } : { removed, error }
  }

  /** After a failed build, lists what it wrote beside the older files, so that a later build can remove either. */
  async fail(): Promise<void> {
    if (this.root === undefined || this.written.size === 0) return
    await this.store(new Map([...this.previous, ...(await this.writtenHashes())]))
  }

  private async writtenHashes(): Promise<Map<string, string>> {
    const files = new Map<string, string>()
    for (const [below, before] of this.written) {
      const path = resolve(this.outDir, below)
      const hash = await contentHash(path)
      // A file that something else changed after the build wrote it is no longer the build's own.
      if (hash !== undefined && before !== undefined && stamp(path) === before) files.set(below, hash)
    }
    return files
  }

  private async store(files: Map<string, string>): Promise<Error | undefined> {
    const sorted = [...files].sort(([a], [b]) => (a < b ? -1 : 1))
    try {
      const file = await listFile(this.root!, this.outDir)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, `${JSON.stringify({ format: FORMAT, files: Object.fromEntries(sorted) })}\n`, 'utf8')
      return undefined
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error))
    }
  }
}
