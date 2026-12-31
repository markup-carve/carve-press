import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, lstatSync, statSync, unlinkSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { BuildError } from './errors.js'
import { withLock } from './lock.js'
import { sha256 } from './render-cache.js'

const FORMAT = 2

/** How long a build that failed anyway waits for the list. */
const FAILED_WAIT_MS = 10_000

/** Written files with their hashes. */
type Files = Map<string, string>

/** Stands for the hash of a symbolic link, which is never removed but can lead to an old file. */
const LINK = 'link'

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

/** Undefined also for a pipe or a device, whose reading may never end. */
async function contentHash(path: string): Promise<string | undefined> {
  try {
    if (!statSync(path).isFile()) return undefined
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer)
    return hash.digest('hex')
  } catch {
    return undefined
  }
}

function isPlainFile(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

/** The real path, also of a folder that does not exist yet. */
async function realOrSelf(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    const parent = dirname(path)
    return parent === path ? path : resolve(await realOrSelf(parent), basename(path))
  }
}

/** The slash-separated path of `path` below `dir`; undefined for `dir` itself and anything outside. */
function pathBelow(dir: string, path: string): string | undefined {
  const below = relative(dir, path)
  if (below === '' || below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below)) return undefined
  return below.split(sep).join('/')
}

/** The list of an output folder, by its real path. */
function listFile(root: string, realOutDir: string): string {
  return resolve(root, `node_modules/.cache/carve-press/output-${sha256(realOutDir).slice(0, 16)}.json`)
}

async function readText(file: string): Promise<string | undefined> {
  return readFile(file, 'utf8').catch(() => undefined)
}

/** The files by source folder. A list that is missing or damaged in any place counts as empty, so nothing is removed. */
function parseList(text: string | undefined, outDir: string): Map<string, Files> {
  const sources = new Map<string, Files>()
  try {
    const stored = JSON.parse(text ?? '') as { format?: unknown; sources?: unknown } | null
    if (stored?.format !== FORMAT || typeof stored.sources !== 'object' || stored.sources === null) return sources
    for (const [source, listed] of Object.entries(stored.sources)) {
      if (typeof listed !== 'object' || listed === null || Array.isArray(listed)) return new Map()
      const files = Object.entries(listed)
      const valid = files.every(([path, hash]) => typeof hash === 'string' && (hash === LINK || /^[0-9a-f]{64}$/.test(hash)) && pathBelow(outDir, resolve(outDir, path)) === path)
      if (!valid) return new Map()
      sources.set(source, new Map(files as [string, string][]))
    }
    return sources
  } catch {
    return new Map()
  }
}

/** The identity of each listed source folder; empty for a damaged list. */
function parseFolders(text: string | undefined): Map<string, string> {
  try {
    const { folders } = JSON.parse(text ?? '') as { folders?: Record<string, unknown> }
    return new Map(Object.entries(folders ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    return new Map()
  }
}

/**
 * Stays the same when a folder is renamed. The time of creation tells it from a later folder that got the
 * same inode; undefined where the file system does not know that time.
 */
function folderIdentity(path: string): string | undefined {
  try {
    const { dev, ino, birthtimeNs } = statSync(path, { bigint: true })
    return birthtimeNs > 0n ? `${dev}:${ino}:${birthtimeNs}` : undefined
  } catch {
    return undefined
  }
}

function isMissing(path: string): boolean {
  try {
    lstatSync(path)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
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
 * file, so that a later build of the same source folder can remove what it no
 * longer writes. A file that is not listed or that changed since is never removed.
 */
export class OutputFiles {
  private readonly written = new Map<string, string | undefined>()
  /** What earlier builds of this source folder wrote. */
  private previous: Files = new Map()
  private source = ''
  private folder: string | undefined
  /** The identities of the other source folders. */
  private folders = new Map<string, string>()

  private constructor(
    private readonly root: string,
    private outDir: string,
    private realOutDir: string,
    /** What builds of other source folders wrote; until `settle`, of every one. */
    private others: Map<string, Files>,
    /** The list as it was when this build started. */
    private text: string | undefined,
    private stamps: Map<string, string | undefined>,
    private state: 'tracked' | 'moved' | 'off',
  ) {}

  /** Takes stock of the output folder; `tracked: false` neither reads nor writes the list. */
  static async load(opts: { root: string; outDir: string; tracked: boolean }): Promise<OutputFiles> {
    const realOutDir = await realOrSelf(opts.outDir)
    const text = opts.tracked ? await readText(listFile(opts.root, realOutDir)) : undefined
    const listed = parseList(text, opts.outDir)
    const stamps = new Map<string, string | undefined>()
    for (const files of listed.values()) for (const below of files.keys()) stamps.set(below, stamp(resolve(opts.outDir, below)))
    return new OutputFiles(opts.root, opts.outDir, realOutDir, listed, text, stamps, opts.tracked ? 'tracked' : 'off')
  }

  /** Call it once the handlers that may move a folder have run. */
  async settle(outDir: string, srcDir: string, publicDir: string): Promise<void> {
    this.outDir = outDir
    if (this.state === 'off') return
    const realOutDir = await realOrSelf(outDir)
    const sources = await Promise.all([this.root, srcDir, publicDir].map(realOrSelf))
    // Where the output folder holds sources, a listed file can have become one.
    if (sources.some((source) => source === realOutDir || pathBelow(realOutDir, source) !== undefined)) {
      this.state = 'off'
      this.others = new Map()
      return
    }
    if (realOutDir !== this.realOutDir) {
      // What the handlers wrote there is not known, so this build only adds to the list.
      this.state = 'moved'
      this.realOutDir = realOutDir
      this.text = await readText(listFile(this.root, realOutDir))
      this.others = parseList(this.text, outDir)
      this.stamps = new Map()
    }
    this.source = relative(this.root, srcDir).split(sep).join('/')
    // Reached through a link, a folder has a second name, and the loss of one name is no rename.
    const below = pathBelow(this.root, srcDir)
    const isLinked = below === undefined || sources[1] !== resolve(sources[0]!, below)
    this.folder = isLinked ? undefined : folderIdentity(srcDir)
    this.separate(this.others)
  }

  /** Splits the list into the files of this source folder, also under an earlier name of it, and those of the others. */
  private separate(listed: Map<string, Files>): void {
    this.previous = listed.get(this.source) ?? new Map()
    listed.delete(this.source)
    this.folders = parseFolders(this.text)
    this.folders.delete(this.source)
    for (const [source, folder] of this.folders) {
      // A folder that is only gone can be a version whose pages are to stay.
      if (folder !== this.folder || !isMissing(resolve(this.root, source))) continue
      this.previous = new Map([...(listed.get(source) ?? []), ...this.previous])
      listed.delete(source)
    }
    this.others = listed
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
    const hash = below === undefined ? undefined : [this.previous, ...this.others.values()].find((files) => files.has(below))?.get(below)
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

  /**
   * Removes what earlier builds wrote and this one did not, then stores the new list. Call it once,
   * after a successful build. Where another build changed the list in the meantime, or `mayRemove`
   * says no, nothing is removed and everything stays listed.
   */
  async finish(mayRemove: () => Promise<boolean>): Promise<{ removed: string[]; error?: Error }> {
    if (this.state === 'off') return { removed: [] }
    try {
      return await this.inTurn(() => this.removeStale(mayRemove))
    } catch (error) {
      // Without its entries, a later build of another source folder could remove a file of this one.
      if (error instanceof BuildError) {
        // `fail` would wait for the same lock again.
        this.state = 'off'
        throw error
      }
      return { removed: [], error: error instanceof Error ? error : new Error(String(error)) }
    }
  }

  /** Runs `update` while no other build updates the list. */
  private async inTurn<T>(update: () => Promise<T>, waitMs?: number): Promise<T> {
    if ((await realOrSelf(this.outDir)) !== this.realOutDir) throw new Error(`${this.outDir} leads to another folder than before the build`)
    const file = listFile(this.root, this.realOutDir)
    await mkdir(dirname(file), { recursive: true })
    return withLock(`${file}.lock`, update, waitMs)
  }

  private async removeStale(mayRemove: () => Promise<boolean>): Promise<{ removed: string[]; error?: Error }> {
    const removed: string[] = []
    const files = await this.writtenHashes()
    const isAllowed = await mayRemove().catch(() => false)
    const isKept = (await this.refresh()) || this.state === 'moved' || !isAllowed
    if (isKept) {
      for (const [below, hash] of this.previous) if (!this.written.has(below)) files.set(below, hash)
    }
    // What another source folder lists as well, such as a shared style sheet, is left to its builds.
    const listed = [...this.others.values()].flatMap((other) => [...other])
    const shared = new Set(listed.map(([below]) => below))
    const sharedFiles = new Set(listed.filter(([, hash]) => hash !== LINK).map(([below]) => identity(resolve(this.outDir, below))))
    sharedFiles.delete(undefined)
    const stale = [...(isKept ? [] : this.previous)].filter(([below]) => !this.written.has(below) && !shared.has(below) && (isLink(resolve(this.outDir, below)) || !sharedFiles.has(identity(resolve(this.outDir, below)))))
    // A path in use can lead to an old file: a link, or another spelling where the file system ignores case.
    const inUse = new Set<string | undefined>()
    if (stale.length > 0) for (const below of [...this.written.keys(), ...shared]) inUse.add(identity(resolve(this.outDir, below)))
    for (const [below] of stale) {
      const path = resolve(this.outDir, below)
      if (!isLink(path)) continue
      inUse.add(identity(path))
      files.set(below, LINK)
    }
    for (const [below, hash] of stale) {
      const path = resolve(this.outDir, below)
      if (!(await this.isUnchanged(path))) {
        // One that cannot be read now stays listed, so that a later build can tell.
        if (isPlainFile(path) && (await contentHash(path)) === undefined) files.set(below, hash)
        continue
      }
      if (inUse.has(identity(path))) {
        files.set(below, hash)
        continue
      }
      try {
        // Another build writes its files before it waits for the lock.
        if (stamp(path) !== this.stamps.get(below)) continue
        unlinkSync(path)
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
    if (this.state === 'off' || this.written.size === 0) return
    const update = async (): Promise<unknown> => {
      await this.refresh()
      return this.store(new Map([...this.previous, ...(await this.writtenHashes())]))
    }
    // The error that made the build fail matters more.
    await this.inTurn(update, FAILED_WAIT_MS).catch(() => undefined)
  }

  /** Reads the list again and tells whether another build changed it since this one started. */
  private async refresh(): Promise<boolean> {
    const text = await readText(listFile(this.root, this.realOutDir))
    if (text === this.text) return false
    this.text = text
    this.separate(parseList(text, this.outDir))
    return true
  }

  private async writtenHashes(): Promise<Map<string, string>> {
    const files = new Map<string, string>()
    for (const [below, before] of this.written) {
      const path = resolve(this.outDir, below)
      const hash = isLink(path) ? LINK : await contentHash(path)
      // A file that something else changed after the build wrote it is no longer the build's own.
      if (hash !== undefined && before !== undefined && stamp(path) === before) files.set(below, hash)
    }
    return files
  }

  private async store(files: Map<string, string>): Promise<Error | undefined> {
    // Without a hash, something else changed the file after this build wrote it.
    const own = new Map<string | undefined, string | undefined>()
    for (const below of this.written.keys()) {
      const path = resolve(this.outDir, below)
      if (!isLink(path)) own.set(identity(path), files.get(below))
    }
    own.delete(undefined)
    for (const other of this.others.values()) {
      for (const [below, hash] of other) {
        const id = identity(resolve(this.outDir, below))
        // Another content no longer belongs to the other build.
        if (this.written.has(below) ? files.get(below) !== hash : hash !== LINK && own.has(id) && own.get(id) !== hash) other.delete(below)
      }
    }
    const sources = new Map([...this.others, [this.source, files]])
    const byName = ([a]: [string, unknown], [b]: [string, unknown]): number => (a < b ? -1 : 1)
    const listed = [...sources].filter(([, list]) => list.size > 0).sort(byName).map(([source, list]) => [source, Object.fromEntries([...list].sort(byName))])
    const identities = new Map(this.folders)
    if (this.folder !== undefined) identities.set(this.source, this.folder)
    const folders = Object.fromEntries(listed.flatMap(([source]) => (identities.has(source as string) ? [[source, identities.get(source as string)]] : [])))
    try {
      const file = listFile(this.root, this.realOutDir)
      const temporary = `${file}.${randomUUID()}.tmp`
      // Replaced as a whole, so that no other build reads half of it.
      await writeFile(temporary, `${JSON.stringify({ format: FORMAT, sources: Object.fromEntries(listed), folders })}\n`, 'utf8')
      await rename(temporary, file)
      return undefined
    } catch (error) {
      return error instanceof Error ? error : new Error(String(error))
    }
  }
}
