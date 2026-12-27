import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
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

/** A list that is missing or damaged in any place counts as empty, so nothing is removed. */
async function readList(file: string, outDir: string): Promise<Map<string, string>> {
  try {
    const stored = JSON.parse(await readFile(file, 'utf8')) as { format?: unknown; files?: unknown } | null
    if (stored?.format !== FORMAT || typeof stored.files !== 'object' || stored.files === null) return new Map()
    const files = Object.entries(stored.files)
    const valid = files.every(([path, hash]) => typeof hash === 'string' && pathBelow(outDir, resolve(outDir, path)) === path)
    return valid ? new Map(files as [string, string][]) : new Map()
  } catch {
    return new Map()
  }
}

/** Changes with every write to the file, whatever the content. */
async function stamp(path: string): Promise<string | undefined> {
  try {
    const { ino, ctimeNs } = await lstat(path, { bigint: true })
    return `${ino}:${ctimeNs}`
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
  private readonly written = new Set<string>()

  private constructor(
    private readonly outDir: string,
    private readonly file: string | undefined,
    private readonly previous: Map<string, string>,
    private readonly stamps: Map<string, string | undefined> = new Map(),
  ) {}

  /** `tracked: false` neither reads nor writes the list. */
  static async load(opts: { root: string; outDir: string; inputs: string[]; tracked: boolean }): Promise<OutputFiles> {
    // The real path is known only once the folder exists.
    if (opts.tracked) await mkdir(opts.outDir, { recursive: true })
    const outDir = await realOrSelf(opts.outDir)
    const inputs = await Promise.all([opts.root, ...opts.inputs].map(realOrSelf))
    // Where the output folder holds sources, a listed file can have become one.
    const mixed = inputs.some((input) => input === outDir || pathBelow(outDir, input) !== undefined)
    if (!opts.tracked || mixed) return new OutputFiles(opts.outDir, undefined, new Map())
    const file = resolve(opts.root, `node_modules/.cache/carve-press/output-${sha256(outDir).slice(0, 16)}.json`)
    const previous = await readList(file, opts.outDir)
    const stamps = new Map<string, string | undefined>()
    for (const below of previous.keys()) stamps.set(below, await stamp(resolve(opts.outDir, below)))
    return new OutputFiles(opts.outDir, file, previous, stamps)
  }

  /** Lists a file this build wrote; `path` is absolute. */
  add(path: string): void {
    const below = pathBelow(this.outDir, path)
    if (below !== undefined) this.written.add(below)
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
    if (before === undefined || before !== (await stamp(path))) return false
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
    if (this.file === undefined) return { removed }
    const files = new Map<string, string>()
    for (const below of [...this.written].sort()) {
      const hash = await contentHash(resolve(this.outDir, below))
      if (hash !== undefined) files.set(below, hash)
    }
    const stale: string[] = []
    for (const below of this.previous.keys()) {
      if (!this.written.has(below) && (await this.isUnchanged(resolve(this.outDir, below)))) stale.push(below)
    }
    if (stale.length > 0) {
      // Two spellings can name one file, where the file system ignores case.
      const identity = async (below: string): Promise<string> => {
        const { dev, ino } = await stat(resolve(this.outDir, below), { bigint: true })
        return `${dev}:${ino}`
      }
      const current = new Set(await Promise.all([...files.keys()].map(identity)))
      for (const below of stale) {
        try {
          if (current.has(await identity(below))) continue
          await unlink(resolve(this.outDir, below))
          removed.push(below)
        } catch {
          // Still listed, so the next build tries again.
          files.set(below, this.previous.get(below)!)
        }
      }
    }
    try {
      await mkdir(dirname(this.file), { recursive: true })
      await writeFile(this.file, `${JSON.stringify({ format: FORMAT, files: Object.fromEntries(files) })}\n`, 'utf8')
      return { removed }
    } catch (error) {
      return { removed, error: error instanceof Error ? error : new Error(String(error)) }
    }
  }
}
