const RE_EXT = /\.crv$/

/** Map a content-relative file path to its route. Routes always start with `/`. */
export function routeForPath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^[./]+/, '')
  const withoutExt = normalized.replace(RE_EXT, '')
  if (withoutExt === 'index') return '/'
  if (withoutExt.endsWith('/index')) return `/${withoutExt.slice(0, -'index'.length)}`
  return `/${withoutExt}`
}

/** Map a route to its output file path, relative to outDir. */
export function outPathForRoute(route: string, cleanUrls: boolean): string {
  const trimmed = route.replace(/^\//, '')
  if (trimmed === '' || trimmed.endsWith('/')) return `${trimmed}index.html`
  return cleanUrls ? `${trimmed}/index.html` : `${trimmed}.html`
}

/** A route comes from a file name, where these characters are literal; in a URL they are syntax. */
function encodeRoute(route: string): string {
  return route.replace(/[%#?]/g, encodeURIComponent)
}

/** The URL path a route is published under: its `.html` file when clean URLs are off. */
export function publicPath(route: string, cleanUrls: boolean): string {
  return `${encodeRoute(route)}${cleanUrls || route.endsWith('/') ? '' : '.html'}`
}

/** Percent-decodes a URL path; undefined for a malformed escape, which a server rejects. */
export function decodePath(path: string): string | undefined {
  try {
    return decodeURIComponent(path)
  } catch {
    return undefined
  }
}

/** The page a link names before any `?` or `#`; an escape that leads to no page can be part of a file name. */
export function linkedRoute(link: string, routes: ReadonlySet<string>): string | undefined {
  const path = linkPath(link)
  const decoded = decodePath(path)
  if (decoded !== undefined && routes.has(decoded)) return decoded
  return routes.has(path) ? path : undefined
}

function linkPath(link: string): string {
  return /^[^?#]*/.exec(link)![0]
}

/** Points a link to one of the `routes` at the published path; any other link stays as it is. */
export function publicLink(link: string, routes: ReadonlySet<string>, cleanUrls: boolean): string {
  const path = linkPath(link)
  const route = linkedRoute(link, routes)
  if (route === undefined) return link
  return `${path === route ? encodeRoute(path) : path}${cleanUrls || route.endsWith('/') ? '' : '.html'}${link.slice(path.length)}`
}

/**
 * Collapse a directory route to its canonical key: `/foo/` and `/foo` name the
 * same page under cleanUrls and write the same output file, so duplicate
 * detection must compare these, not raw routes. The site root stays `/`.
 */
export function routeKey(route: string): string {
  return route === '/' ? '/' : route.replace(/\/$/, '')
}

/**
 * Publish a page at a route that does not follow its path. A source tree
 * organized for editing (`packages/a/docs/index.crv`) rarely matches the URL
 * tree a reader should see (`/a/`).
 *
 * A key is a content-relative source path; a trailing `/*` on both sides moves
 * a whole directory. Patterns are matched longest-first, so a specific entry
 * beats the prefix it sits under regardless of config order.
 */
export function rewriteRoute(relPath: string, rewrites: Record<string, string>): string | undefined {
  const normalized = relPath.replace(/\\/g, '/')
  const exact = rewrites[normalized]
  if (exact !== undefined) return normalizeRewriteTarget(exact)

  const patterns = Object.keys(rewrites)
    .filter((key) => key.endsWith('/*'))
    .sort((a, b) => b.length - a.length)
  for (const key of patterns) {
    const prefix = key.slice(0, -1)
    if (!normalized.startsWith(prefix)) continue
    const target = rewrites[key]!
    if (!target.endsWith('/*')) return normalizeRewriteTarget(target)
    return normalizeRewriteTarget(`${target.slice(0, -1)}${normalized.slice(prefix.length)}`)
  }
  return undefined
}

function normalizeRewriteTarget(target: string): string {
  const withSlash = target.startsWith('/') ? target : `/${target}`
  return routeForPath(withSlash.replace(/^\//, ''))
}
