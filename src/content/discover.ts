import { readdir, readFile } from 'node:fs/promises'
import { resolve, relative, sep } from 'node:path'
import { rewriteRoute, routeForPath, routeKey } from './route.js'
import { splitFrontmatter } from './frontmatter.js'
import { BuildError } from '../errors.js'

export interface Page {
  route: string
  /** Absolute path on disk. */
  srcPath: string
  /** Path relative to srcDir, always with forward slashes. */
  relPath: string
  frontmatter: Record<string, unknown>
  /** Body only; frontmatter has been split off. */
  source: string
  /** Complete file contents, used by dev-only cache invalidation. */
  rawSource?: string
  bodyStartLine: number
}

/**
 * `.crv` is the only Carve extension - the spec states it and no second form,
 * and intellij-carve dropped `.carve` in 0.1.2 with an instruction to rename.
 * A site that routed `.carve` published pages no other tool in the org reads.
 */
const RE_PAGE = /\.crv$/

/** Translate a `srcExclude` glob into a matcher. Only `*` and `**` are supported. */
function globToRegExp(glob: string): RegExp {
  // `*` is deliberately absent from the escape class so it survives to the
  // second pass. That pass alternates `**` ahead of `*`, so a two-star segment
  // is never consumed as two single stars - which is why this is one pass with
  // an alternation rather than two sequential replaces needing a placeholder.
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  const body = escaped.replace(/\*\*|\*/g, (match) => (match === '**' ? '.*' : '[^/]*'))
  return new RegExp(`^${body}$`)
}

/** Whether a path relative to `srcDir` matches one of the `srcExclude` globs. */
export function excludeMatcher(srcExclude: string[]): (relPath: string) => boolean {
  const excludes = srcExclude.map(globToRegExp)
  return (relPath) => excludes.some((re) => re.test(relPath))
}

async function walk(dir: string, base: string, found: string[]): Promise<void> {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (error) {
    // A locked directory would otherwise reach the user as a raw EACCES with a
    // Node-internal stack trace. There is no line or column to report for a
    // directory, so BuildError carries the path in its details instead.
    const reason = error instanceof Error ? error.message : String(error)
    throw new BuildError(`cannot read content directory ${dir}`, [reason])
  }
  for (const entry of entries) {
    const full = resolve(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) continue
      await walk(full, base, found)
    } else if (RE_PAGE.test(entry.name)) {
      found.push(relative(base, full).split(sep).join('/'))
    }
  }
}

export async function discoverPages(
  srcDir: string,
  srcExclude: string[],
  rewrites: Record<string, string> = {},
): Promise<Page[]> {
  const relPaths: string[] = []
  await walk(srcDir, srcDir, relPaths)
  const isExcluded = excludeMatcher(srcExclude)
  // Sorted so build output, route order, and prev/next never depend on the
  // filesystem's readdir order.
  relPaths.sort()

  // A rewrite that matches nothing is a silent no-op otherwise, and the author
  // has no way to tell a typo from a page that moved.
  const unused = Object.keys(rewrites).filter((key) =>
    key.endsWith('/*')
      ? !relPaths.some((relPath) => relPath.replace(/\\/g, '/').startsWith(key.slice(0, -1)))
      : !relPaths.includes(key.replace(/\\/g, '/')),
  )
  if (unused.length > 0) {
    throw new BuildError(`${unused.length} rewrite(s) match no source file`, unused)
  }

  const pages: Page[] = []
  const seen = new Map<string, string>()
  for (const relPath of relPaths) {
    if (isExcluded(relPath)) continue
    const route = rewriteRoute(relPath, rewrites) ?? routeForPath(relPath)
    // Keyed on routeKey, not route: `foo.crv` and `foo/index.crv` yield
    // different routes but the same output file under cleanUrls, so comparing
    // raw routes would let one silently overwrite the other.
    const key = routeKey(route)
    const previous = seen.get(key)
    if (previous !== undefined) {
      throw new BuildError(`duplicate route ${key}`, [
        `${previous} and ${relPath} both resolve to ${key}`,
      ])
    }
    seen.set(key, relPath)
    const srcPath = resolve(srcDir, relPath)
    const raw = await readFile(srcPath, 'utf8')
    const { data, body, bodyStartLine } = splitFrontmatter(raw, relPath)
    pages.push({ route, srcPath, relPath, frontmatter: data, source: body, rawSource: raw, bodyStartLine })
  }
  return pages
}
