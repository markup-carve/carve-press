import { execFile } from 'node:child_process'
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { basename, dirname, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import {
  resolveConfig,
  type CarvePressConfig,
  type HeadTag,
  type LocaleConfig,
  type PlaygroundConfig,
  type SidebarConfigGroup,
  type SidebarGroup,
  type SidebarItem,
  type ThemeConfig,
  type ThemeLabels,
  type UserConfig,
} from './config.js'
import { discoverPages, excludeMatcher, type Page } from './content/discover.js'
import { outPathForRoute, routeKey } from './content/route.js'
import { buildExtensionStack } from './render/extensions.js'
import type { NormalizedIsland } from './render/islands.js'
import type { ShikiOptions } from './render/shiki.js'
import { renderPage, type RenderContext, type RenderedPage } from './render/page.js'
import { resolveByPrefix, resolveSidebar, resolvePrevNext, type FlatLink } from './nav.js'
import { LAYOUTS } from './layout/doc.js'
import {
  validateLinks,
  validateNav,
  validateCrossrefs,
  validatePageNavOverrides,
} from './validate.js'
import { importConfig } from './config-loader.js'
import { BuildEventBus } from './events.js'
import type { RedirectEntry } from './events.js'
import { BuildError, SourceError } from './errors.js'
import { OutputFiles } from './outputs.js'
import { renderCacheBlocker, sha256, type RenderCache, type RenderStats } from './render-cache.js'

const require = createRequire(import.meta.url)
const execFileAsync = promisify(execFile)
const defaultThemePath = require.resolve('../theme/default.css')
const defaultSearchScriptPath = require.resolve('../theme/search.js')
const miniSearchScriptPath = resolveMiniSearchScriptPath()
const defaultPlaygroundScriptPath = require.resolve('../theme/playground.js')
const defaultTableScrollScriptPath = require.resolve('../theme/table-scroll.js')
const defaultCodeCopyScriptPath = require.resolve('../theme/code-copy.js')
const defaultOutlineScriptPath = require.resolve('../theme/outline.js')
const defaultNavScriptPath = require.resolve('../theme/nav.js')
const defaultIslandsScriptPath = require.resolve('../theme/islands.js')
const carveGrammarPath = require.resolve('@markup-carve/carve-grammars/textmate/carve.tmLanguage.json')
const carveEngineDistPath = resolve(dirname(carveGrammarPath), '../../carve/dist')
let configLoadVersion = 0

export interface BuildResult {
  rendered: RenderedPage[]
  outDir: string
  routes: string[]
  renderStats: RenderStats
  /** Why the render cache passed in was not used, when it was not. */
  renderCacheBlocked?: string
  /** Files of earlier builds that this one removed, relative to `outDir`. */
  removed: string[]
  /** A link in `srcDir` or `publicDir`, relative to the project, that kept this build from removing files of earlier ones. */
  unreadLink?: string
  /** Why the list of written files could not be stored, when it could not. */
  outputListError?: Error
}

export type { RenderCache, RenderStats } from './render-cache.js'

async function configExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch (error) {
    if (
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return false
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new BuildError(`cannot inspect config file ${path}`, [reason])
  }
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    if (
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return false
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new BuildError(`cannot inspect directory ${path}`, [reason])
  }
}

/**
 * The engine's `dist/` publishes a `.js.map` and a `.d.ts` beside every module.
 * A declaration has no runtime meaning and a map is fetched only by devtools, so
 * copying them put 7,595,001 bytes into the deploy that no reader requests - 54
 * percent of this repository's own site, against 4,165,434 bytes of JavaScript
 * that the playground's `import('./carve/index.js')` actually walks (#70).
 *
 * A denylist rather than a `.js` allowlist: the point is to drop compile-time
 * and debugger artifacts, and an engine release that starts shipping a `.wasm`
 * or a `.json` beside its modules should keep working without an edit here.
 */
function isEngineRuntimeFile(name: string): boolean {
  return !name.endsWith('.map') && !name.endsWith('.d.ts')
}

/**
 * Skipping the maps leaves the `sourceMappingURL` comment pointing at a file
 * that is no longer there, which is a 404 for every reader who has devtools
 * open. Dropping the comment with the map is what makes the omission invisible
 * rather than merely smaller.
 */
function withoutSourceMappingComment(source: string): string {
  return source.replace(/\n?\/\/# sourceMappingURL=.*\n?$/, '\n')
}

/** A bare import the browser cannot resolve, and the copied module it points at. */
interface BrowserImport {
  specifier: string
  target: string
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function withBrowserImports(source: string, destPath: string, imports: readonly BrowserImport[]): string {
  let result = source
  for (const { specifier, target } of imports) {
    const relativePath = relative(dirname(destPath), target).split(sep).join('/')
    const path = relativePath.startsWith('.') ? relativePath : `./${relativePath}`
    result = result.replace(
      new RegExp(`(\\bfrom\\s*|\\bimport\\s*\\(?\\s*)(["'])${escapeRegExp(specifier)}\\2`, 'g'),
      (_match, lead: string, quote: string) => `${lead}${quote}${path}${quote}`,
    )
  }
  return result
}

async function copyEngineRuntime(
  src: string,
  dest: string,
  imports: readonly BrowserImport[],
  outputs: OutputFiles,
  skip: readonly string[] = [],
): Promise<void> {
  const entries = await readdir(src, { withFileTypes: true })
  await mkdir(dest, { recursive: true })
  for (const entry of entries) {
    if (skip.includes(entry.name)) continue
    const srcPath = resolve(src, entry.name)
    const destPath = resolve(dest, entry.name)
    if (entry.isDirectory()) {
      await copyEngineRuntime(srcPath, destPath, imports, outputs)
    } else if (entry.isFile() && isEngineRuntimeFile(entry.name)) {
      await mkdir(dirname(destPath), { recursive: true })
      if (entry.name.endsWith('.js')) {
        const source = withoutSourceMappingComment(await readFile(srcPath, 'utf8'))
        await writeFile(destPath, withBrowserImports(source, destPath, imports))
      } else {
        await copyFile(srcPath, destPath)
      }
      outputs.add(destPath)
    }
  }
}

/**
 * The 0.2 engine's shared chunk imports `parse5` (and parse5 imports
 * `entities`) by bare name, which a browser without an import map cannot load,
 * so the playground's `import('./carve/index.js')` failed before it ran. Both
 * packages are copied as ES modules under `assets/carve/vendor/` and every bare
 * import is rewritten to a relative path.
 */
async function copyEngineWithDependencies(engineDir: string, outputs: OutputFiles): Promise<void> {
  const engineRequire = createRequire(resolve(carveEngineDistPath, 'index.js'))
  const parse5Cjs = engineRequire.resolve('parse5')
  const parse5Esm = resolve(dirname(parse5Cjs), '..')
  const entitiesEsm = resolve(dirname(createRequire(parse5Cjs).resolve('entities/decode')), '../esm')
  const parse5Dir = resolve(engineDir, 'vendor/parse5')
  const entitiesDir = resolve(engineDir, 'vendor/entities')
  const modules = [
    { specifier: 'parse5', from: resolve(parse5Esm, 'index.js'), target: resolve(parse5Dir, 'index.js') },
    { specifier: 'entities/decode', from: resolve(entitiesEsm, 'decode.js'), target: resolve(entitiesDir, 'decode.js') },
    { specifier: 'entities/escape', from: resolve(entitiesEsm, 'escape.js'), target: resolve(entitiesDir, 'escape.js') },
  ]
  for (const { from } of modules) {
    if (!(await fileExists(from))) {
      throw new BuildError('cannot copy the playground engine', [`missing ES module ${from}`])
    }
  }
  const imports: BrowserImport[] = modules.map(({ specifier, target }) => ({ specifier, target }))
  await copyEngineRuntime(carveEngineDistPath, engineDir, imports, outputs)
  await copyEngineRuntime(parse5Esm, parse5Dir, imports, outputs, ['cjs'])
  await copyEngineRuntime(entitiesEsm, entitiesDir, imports, outputs)
}

/** A link that the build does not read, so what lies behind it may be missing from the sources. */
class UnreadLink extends Error {
  constructor(readonly path: string) {
    super(`${path} is a link`)
  }
}

async function leadsToFile(path: string): Promise<boolean> {
  return stat(path).then((stats) => stats.isFile(), () => false)
}

/** The pages below `srcDir` with their time of change. Page discovery does not follow a linked folder, so one throws. */
async function pageState(srcDir: string, srcExclude: string[], folder = ''): Promise<string[]> {
  const isExcluded = excludeMatcher(srcExclude)
  const isFolderExcluded = excludeMatcher(srcExclude.filter((glob) => glob.endsWith('**')))
  const files: string[] = []
  for (const entry of await readdir(resolve(srcDir, folder), { withFileTypes: true })) {
    const relPath = folder + entry.name
    const path = resolve(srcDir, relPath)
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) continue
      files.push(...(await pageState(srcDir, srcExclude, `${relPath}/`)))
    } else if (entry.isSymbolicLink() && !isFolderExcluded(`${relPath}/`) && !(await leadsToFile(path))) {
      throw new UnreadLink(path)
    } else if (entry.name.endsWith('.crv') && !isExcluded(relPath)) {
      files.push(`${relPath}:${(await stat(path, { bigint: true })).ctimeNs}`)
    }
  }
  return files.sort()
}

/** The files below `dir` with their time of change. The build does not copy a link, so one throws. */
async function publicState(dir: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name)
    if (entry.isSymbolicLink()) throw new UnreadLink(path)
    if (entry.isDirectory()) {
      files.push(...(await publicState(path)))
    } else files.push(`${path}:${(await stat(path, { bigint: true })).ctimeNs}`)
  }
  return files.sort()
}

/** Returns the copied files, relative to `src`. */
async function copyDirectoryContents(src: string, dest: string, outputs: OutputFiles): Promise<string[]> {
  const copied: string[] = []
  const entries = await readdir(src, { withFileTypes: true })
  await mkdir(dest, { recursive: true })
  for (const entry of entries) {
    const srcPath = resolve(src, entry.name)
    const destPath = resolve(dest, entry.name)
    if (entry.isDirectory()) {
      for (const file of await copyDirectoryContents(srcPath, destPath, outputs)) copied.push(`${entry.name}/${file}`)
    } else if (entry.isFile()) {
      await mkdir(dirname(destPath), { recursive: true })
      await copyFile(srcPath, destPath)
      outputs.add(destPath)
      copied.push(entry.name)
    }
  }
  return copied
}


/**
 * Content-addressed asset names. Without them a CDN with long cache headers
 * keeps serving the previous deploy's CSS, and the site looks broken for
 * exactly the readers whose cache is warmest.
 */
export type AssetManifest = Record<string, string>

function hashed(name: string, content: string | Uint8Array, hash: boolean): string {
  if (!hash) return name
  const digest = createHash('sha256').update(content).digest('hex').slice(0, 8)
  const dot = name.lastIndexOf('.')
  return dot === -1 ? `${name}.${digest}` : `${name.slice(0, dot)}.${digest}${name.slice(dot)}`
}

async function emitAsset(
  outDir: string,
  name: string,
  content: string | Uint8Array,
  manifest: AssetManifest,
  hash: boolean,
  outputs: OutputFiles,
): Promise<void> {
  const emitted = hashed(name, content, hash)
  const outPath = resolve(outDir, 'assets', emitted)
  await mkdir(dirname(outPath), { recursive: true })
  await writeFile(outPath, content)
  outputs.add(outPath)
  manifest[name] = emitted
}

async function writeThemeCss(opts: {
  root: string
  outDir: string
  css?: string
  extraCss?: string[]
  manifest: AssetManifest
  hash: boolean
  outputs: OutputFiles
}): Promise<void> {
  const source = opts.css === undefined ? defaultThemePath : resolve(opts.root, opts.css)
  const parts = [await readFile(source, 'utf8')]
  for (const extra of opts.extraCss ?? []) {
    parts.push(await readFile(resolve(opts.root, extra), 'utf8'))
  }
  const css = parts.join('\n')
  await emitAsset(opts.outDir, 'style.css', css, opts.manifest, opts.hash, opts.outputs)
}

async function writeSearchScript(outDir: string, manifest: AssetManifest, hash: boolean, outputs: OutputFiles): Promise<void> {
  const library = await readFile(miniSearchScriptPath)
  await emitAsset(outDir, 'minisearch.js', library, manifest, hash, outputs)
  // The search client imports the library by name, so a hashed library has to
  // be renamed inside the importer too or the module simply fails to load.
  const client = (await readFile(defaultSearchScriptPath, 'utf8')).replace(
    "'./minisearch.js'",
    `'./${manifest['minisearch.js']}'`,
  )
  await emitAsset(outDir, 'search.js', client, manifest, hash, outputs)
}

function resolveMiniSearchScriptPath(): string {
  try {
    return require.resolve('minisearch/dist/es/index.js')
  } catch {
    const entry = require.resolve('minisearch')
    if (entry.endsWith('dist/cjs/index.cjs')) return resolve(dirname(entry), '../es/index.js')
    return resolve(dirname(entry), 'dist/es/index.js')
  }
}

function partitionNotFoundPage(pages: Page[]): { pages: Page[]; notFoundPage?: Page } {
  const notFound = pages.find((page) => page.relPath === '404.crv' || page.relPath === '404.carve')
  if (notFound === undefined) return { pages }
  return { pages: pages.filter((page) => page !== notFound), notFoundPage: notFound }
}

function validateUniqueRoutes(pages: Page[]): void {
  const seen = new Map<string, string>()
  for (const page of pages) {
    const key = routeKey(page.route)
    const previous = seen.get(key)
    if (previous !== undefined) {
      throw new BuildError(`duplicate route ${key}`, [
        `${previous} and ${page.relPath} both resolve to ${key}`,
      ])
    }
    seen.set(key, page.relPath)
  }
}

function builtInNotFoundPage(srcDir: string, title: string): Page {
  return {
    route: '/404',
    srcPath: resolve(srcDir, '404.crv'),
    relPath: '404.crv',
    frontmatter: { title },
    source: 'The page you requested could not be found. [Return home](/).\n',
    bodyStartLine: 1,
  }
}

interface ActiveLocale {
  prefix: string
  lang: string
  label: string
  title: string
  description?: string
  themeConfig: ThemeConfig
  labels: ThemeLabels
}

interface PageMeta {
  head: HeadTag[]
  image?: string
  outlineLevels?: [number, number] | false
  aside: boolean
  sidebar: boolean
  prev?: FlatLink | false
  next?: FlatLink | false
  editLink: boolean
  lastUpdated: boolean
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function isGeneratedSidebarGroup(group: SidebarConfigGroup): group is SidebarConfigGroup & { generate: string } {
  return typeof (group as { generate?: unknown }).generate === 'string'
}

function sourceError(page: Page, key: string): SourceError {
  return new SourceError(page.relPath, 1, 1, `frontmatter: invalid ${key}`)
}

function validUrl(value: string): boolean {
  return value.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')
}

function pageHead(page: Page): HeadTag[] {
  const value = page.frontmatter.head
  if (value === undefined) return []
  if (!Array.isArray(value)) throw sourceError(page, 'head')
  const out: HeadTag[] = []
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string') {
      throw sourceError(page, 'head')
    }
    const attrs = objectValue(entry[1])
    if (attrs === undefined || Object.values(attrs).some((attr) => typeof attr !== 'string')) {
      throw sourceError(page, 'head')
    }
    out.push([entry[0], attrs as Record<string, string>])
  }
  return out
}

function imageMeta(page: Page): string | undefined {
  const key = page.frontmatter.image === undefined ? 'ogImage' : 'image'
  const image = page.frontmatter[key]
  if (image === undefined) return undefined
  if (typeof image !== 'string' || image === '' || !validUrl(image)) throw sourceError(page, key)
  return image
}

function outlineLevels(page: Page): [number, number] | false | undefined {
  const value = page.frontmatter.outline
  if (value === undefined) return undefined
  if (value === false) return false
  if (value === 'deep') return [2, 6]
  if (typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 6) return [value, value]
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    Number.isInteger(value[0]) &&
    Number.isInteger(value[1]) &&
    value[0] >= 1 &&
    value[1] <= 6 &&
    value[0] <= value[1]
  ) {
    return [value[0], value[1]]
  }
  throw sourceError(page, 'outline')
}

function navOverride(page: Page, key: 'prev' | 'next'): FlatLink | false | undefined {
  const value = page.frontmatter[key]
  if (value === undefined) return undefined
  if (value === false) return false
  const record = objectValue(value)
  if (record === undefined || typeof record.text !== 'string' || typeof record.link !== 'string') {
    throw sourceError(page, key)
  }
  return { text: record.text, link: record.link }
}

function booleanFlag(page: Page, key: 'aside' | 'sidebar' | 'editLink' | 'lastUpdated'): boolean | undefined {
  const value = page.frontmatter[key]
  if (value === undefined) return undefined
  if (value === false) return false
  throw sourceError(page, key)
}

function pageMeta(page: Page): PageMeta {
  const order = page.frontmatter.order
  if (order !== undefined && typeof order !== 'number') throw sourceError(page, 'order')
  return {
    head: pageHead(page),
    image: imageMeta(page),
    outlineLevels: outlineLevels(page),
    aside: booleanFlag(page, 'aside') !== false,
    sidebar: booleanFlag(page, 'sidebar') !== false,
    prev: navOverride(page, 'prev'),
    next: navOverride(page, 'next'),
    editLink: booleanFlag(page, 'editLink') !== false,
    lastUpdated: booleanFlag(page, 'lastUpdated') !== false,
  }
}

function activeLocale(config: CarvePressConfig, route: string): ActiveLocale {
  const fallback: LocaleConfig = {
    lang: 'en',
    label: 'English',
  }
  const locales = Object.keys(config.locales).length === 0 ? { '/': fallback } : config.locales
  const locale = resolveByPrefix(route, locales) ?? fallback
  const prefix = Object.entries(locales).find(([, value]) => value === locale)?.[0] ?? '/'
  const labels = { ...config.themeConfig.labels, ...(locale.themeConfig?.labels ?? {}) }
  const themeConfig: ThemeConfig = {
    ...config.themeConfig,
    nav: locale.themeConfig?.nav ?? config.themeConfig.nav,
    sidebar: locale.themeConfig?.sidebar ?? config.themeConfig.sidebar,
    footer: locale.themeConfig?.footer ?? config.themeConfig.footer,
    editLink: locale.themeConfig?.editLink ?? config.themeConfig.editLink,
    versions: locale.themeConfig?.versions ?? config.themeConfig.versions,
    outline: {
      level:
        locale.themeConfig?.outline?.level === undefined
          ? config.themeConfig.outline.level
          : locale.themeConfig.outline.level === 'deep'
            ? [2, 6]
            : locale.themeConfig.outline.level === false
              ? [7, 6]
              : typeof locale.themeConfig.outline.level === 'number'
                ? [locale.themeConfig.outline.level, locale.themeConfig.outline.level]
                : locale.themeConfig.outline.level,
    },
    labels,
  }
  return {
    prefix,
    lang: locale.lang,
    label: locale.label,
    title: locale.title ?? config.title,
    description: locale.description ?? config.description,
    themeConfig,
    labels,
  }
}

/**
 * The theme stamps pages with it, and the sitemap reports it as `lastmod`, so
 * one git pass covers both. Collecting it for a site that shows neither would
 * be a git log nobody reads.
 */
function shouldCollectLastUpdated(config: CarvePressConfig): boolean {
  return config.themeConfig.lastUpdated === true || config.extensions.some((extension) => extension.name === 'sitemap')
}

function renderOutlineLevels(levels: [number, number] | false): [number, number] | false {
  return levels === false || levels[0] > levels[1] ? false : levels
}

function sortPagesForSidebar(a: RenderedPage, b: RenderedPage): number {
  const aIndex = a.page.relPath.split('/').at(-1)?.startsWith('index.') === true
  const bIndex = b.page.relPath.split('/').at(-1)?.startsWith('index.') === true
  if (aIndex !== bIndex) return aIndex ? -1 : 1
  const aOrder = a.page.frontmatter.order
  const bOrder = b.page.frontmatter.order
  if (typeof aOrder === 'number' && typeof bOrder === 'number' && aOrder !== bOrder) return aOrder - bOrder
  if (typeof aOrder === 'number' && typeof bOrder !== 'number') return -1
  if (typeof aOrder !== 'number' && typeof bOrder === 'number') return 1
  return a.searchDoc.title.localeCompare(b.searchDoc.title)
}

function generatedSidebarItems(prefix: string, rendered: RenderedPage[]): SidebarItem[] {
  const children = new Map<string, RenderedPage[]>()
  const direct: RenderedPage[] = []
  for (const page of rendered) {
    if (!page.page.route.startsWith(prefix)) continue
    if (page.page.frontmatter.sidebar === false || page.page.frontmatter.draft === true) continue
    const rest = page.page.route.slice(prefix.length)
    if (rest === '' || !rest.includes('/')) {
      direct.push(page)
      continue
    }
    const dir = rest.slice(0, rest.indexOf('/') + 1)
    children.set(dir, [...(children.get(dir) ?? []), page])
  }

  const items: SidebarItem[] = direct.sort(sortPagesForSidebar).map((page) => ({
    text: page.searchDoc.title,
    link: page.page.route,
  }))
  for (const [dir, pages] of [...children.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const dirPrefix = `${prefix}${dir}`
    const index = pages.find((page) => page.page.route === dirPrefix)
    items.push({
      text: index?.searchDoc.title ?? dir.replace(/\/$/, ''),
      ...(index === undefined ? {} : { link: index.page.route }),
      items: generatedSidebarItems(
        dirPrefix,
        index === undefined ? pages : pages.filter((page) => page !== index),
      ),
    })
  }
  return items
}

function expandSidebar(
  sidebar: Record<string, SidebarConfigGroup[]>,
  rendered: RenderedPage[],
): Record<string, SidebarGroup[]> {
  return Object.fromEntries(
    Object.entries(sidebar).map(([key, groups]) => [
      key,
      groups.map((group) =>
        isGeneratedSidebarGroup(group)
          ? {
              text: group.text,
              collapsed: group.collapsed,
              items: generatedSidebarItems(group.generate, rendered),
            }
          : group,
      ),
    ]),
  )
}


/**
 * Copies the site's own island modules and the loader that imports them. The
 * modules belong to the site; nothing here bundles or transforms them, which is
 * why a site with islands still ships no framework it did not choose.
 */
async function writeIslandAssets(opts: {
  root: string
  outDir: string
  base: string
  islands: Record<string, NormalizedIsland>
  manifest: AssetManifest
  hash: boolean
  outputs: OutputFiles
}): Promise<Record<string, string>> {
  const urls: Record<string, string> = {}
  for (const [name, island] of Object.entries(opts.islands)) {
    const source = resolve(opts.root, island.module)
    let content: Buffer
    try {
      content = await readFile(source)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new BuildError(`island "${name}" module cannot be read: ${source}`, [reason])
    }
    const logical = `islands/${name}.js`
    await emitAsset(opts.outDir, logical, content, opts.manifest, opts.hash, opts.outputs)
    urls[name] = `${opts.base.replace(/\/$/, '')}/assets/${opts.manifest[logical]}`
  }
  await emitAsset(opts.outDir, 'islands.js', await readFile(defaultIslandsScriptPath), opts.manifest, opts.hash, opts.outputs)
  return urls
}

async function writeTableScrollScript(outDir: string, manifest: AssetManifest, hash: boolean, outputs: OutputFiles): Promise<void> {
  await emitAsset(outDir, 'table-scroll.js', await readFile(defaultTableScrollScriptPath), manifest, hash, outputs)
}

async function writeCodeCopyScript(outDir: string, manifest: AssetManifest, hash: boolean, outputs: OutputFiles): Promise<void> {
  await emitAsset(outDir, 'code-copy.js', await readFile(defaultCodeCopyScriptPath), manifest, hash, outputs)
}

async function writeOutlineScript(outDir: string, manifest: AssetManifest, hash: boolean, outputs: OutputFiles): Promise<void> {
  await emitAsset(outDir, 'outline.js', await readFile(defaultOutlineScriptPath), manifest, hash, outputs)
}

async function writeNavScript(outDir: string, manifest: AssetManifest, hash: boolean, outputs: OutputFiles): Promise<void> {
  await emitAsset(outDir, 'nav.js', await readFile(defaultNavScriptPath), manifest, hash, outputs)
}

async function copyConfiguredPlaygroundAssets(
  outDir: string,
  playground: PlaygroundConfig,
  outputs: OutputFiles,
): Promise<void> {
  const playgroundDir = resolve(outDir, 'assets/playground')
  if (playground.wasmEngine !== undefined) {
    await copyDirectoryContents(playground.wasmEngine, resolve(playgroundDir, basename(playground.wasmEngine)), outputs)
  }
  if (playground.mermaid !== undefined) {
    await mkdir(playgroundDir, { recursive: true })
    const outPath = resolve(playgroundDir, basename(playground.mermaid))
    await copyFile(playground.mermaid, outPath)
    outputs.add(outPath)
  }
  if (playground.chart !== undefined) {
    await mkdir(playgroundDir, { recursive: true })
    const outPath = resolve(playgroundDir, basename(playground.chart))
    await copyFile(playground.chart, outPath)
    outputs.add(outPath)
  }
}

async function writePlaygroundAssets(
  outDir: string,
  playground: PlaygroundConfig,
  manifest: AssetManifest,
  hash: boolean,
  outputs: OutputFiles,
): Promise<void> {
  await emitAsset(outDir, 'playground.js', await readFile(defaultPlaygroundScriptPath), manifest, hash, outputs)
  await copyEngineWithDependencies(resolve(outDir, 'assets/carve'), outputs)
  await copyConfiguredPlaygroundAssets(outDir, playground, outputs)
}

async function collectGitUpdatedTimes(root: string, srcDir: string): Promise<Map<string, Date>> {
  try {
    const top = await execFileAsync('git', ['-C', root, 'rev-parse', '--show-toplevel'])
    const topLevel = top.stdout.trim()
    if (topLevel === '') return new Map()
    const srcPathspec = relative(topLevel, srcDir).split(sep).join('/')
    const pathspec = srcPathspec === '' ? '.' : srcPathspec
    const log = await execFileAsync('git', ['-C', root, 'log', '--format=%ct', '--name-only', '--', pathspec], {
      maxBuffer: 1024 * 1024 * 20,
    })
    const times = new Map<string, Date>()
    let current: Date | undefined
    for (const line of log.stdout.split(/\r?\n/)) {
      if (line === '') continue
      if (/^\d+$/.test(line)) {
        current = new Date(Number(line) * 1000)
        continue
      }
      if (current === undefined) continue
      const absPath = resolve(topLevel, line)
      if (!times.has(absPath)) times.set(absPath, current)
    }
    return times
  } catch {
    return new Map()
  }
}

async function collectLastUpdatedTimes(root: string, srcDir: string, pages: Page[]): Promise<Map<string, Date>> {
  const gitTimes = await collectGitUpdatedTimes(root, srcDir)
  const times = new Map<string, Date>()
  for (const page of pages) {
    const gitTime = gitTimes.get(page.srcPath)
    if (gitTime !== undefined) {
      times.set(page.srcPath, gitTime)
      continue
    }
    try {
      times.set(page.srcPath, (await stat(page.srcPath)).mtime)
    } catch {
      // Last-updated metadata must not decide whether a content page builds.
    }
  }
  return times
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch (error) {
    if (
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    ) {
      return false
    }
    const reason = error instanceof Error ? error.message : String(error)
    throw new BuildError(`cannot inspect route manifest ${path}`, [reason])
  }
}

function manifestText(routes: Iterable<string>): string {
  return `${JSON.stringify([...routes].sort(), null, 2)}\n`
}

async function readRouteManifest(path: string): Promise<string[]> {
  let raw
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new BuildError(`cannot read route manifest ${path}`, [reason])
  }
  let parsed
  try {
    parsed = JSON.parse(raw) as unknown
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new BuildError(`cannot parse route manifest ${path}`, [reason])
  }
  if (!Array.isArray(parsed) || parsed.some((route) => typeof route !== 'string')) {
    throw new BuildError(`route manifest ${path} must be a JSON array of route strings`)
  }
  return parsed as string[]
}

async function validateRouteManifest(opts: {
  root: string
  manifest: string | false
  routes: Set<string>
  redirects: RedirectEntry[]
}): Promise<void> {
  if (opts.manifest === false) return
  const manifestPath = resolve(opts.root, opts.manifest)
  if (!(await fileExists(manifestPath))) return
  const previous = await readRouteManifest(manifestPath)
  const redirectSources = new Set(opts.redirects.map((entry) => entry.source))
  const missing = previous.filter((route) => !opts.routes.has(route) && !redirectSources.has(route))
  if (missing.length === 0) return
  throw new BuildError(
    `${missing.length} published route(s) disappeared without a redirect (${opts.manifest})`,
    [
      ...missing,
      '',
      'Restore the page, add redirectFrom to the page that replaced it, or add a redirects entry.',
    ],
  )
}

async function writeRouteManifest(root: string, manifest: string | false, routes: Set<string>): Promise<void> {
  if (manifest === false) return
  const manifestPath = resolve(root, manifest)
  await mkdir(dirname(manifestPath), { recursive: true })
  await writeFile(manifestPath, manifestText(routes), 'utf8')
}

/** Load `carve-press.config.{ts,js,mjs}` from a project root. */
export async function loadConfig(root: string, opts: { bustCache?: boolean } = {}): Promise<UserConfig> {
  for (const name of ['carve-press.config.ts', 'carve-press.config.js', 'carve-press.config.mjs']) {
    const path = resolve(root, name)
    if (!(await configExists(path))) continue

    const href =
      `${pathToFileURL(path).href}${
        opts.bustCache === true ? `?t=${Date.now()}-${configLoadVersion += 1}` : ''
      }`
    const mod = (await importConfig(path, href)) as { default?: UserConfig }
    if (mod.default === undefined) {
      throw new BuildError(`${name} has no default export`)
    }
    return mod.default
  }
  throw new BuildError(`no carve-press.config.{ts,js,mjs} found in ${root}`)
}

export interface BuildOptions {
  root: string
  config: UserConfig
  shiki?: ShikiOptions
  renderCache?: RenderCache
  /**
   * The dev server checks the route manifest but never rewrites it. Writing on
   * every save mutates the repository while the author types, and the file
   * lives next to the config, which the config watcher watches - so writing it
   * made every rebuild trigger the next one.
   */
  writeManifest?: boolean
  /** Remove what earlier builds of the same `srcDir` left in `outDir` and this one does not write. Default true. */
  removeStale?: boolean
}

export async function buildSite(opts: BuildOptions): Promise<BuildResult> {
  const run: { outputs?: OutputFiles } = {}
  try {
    return await runBuild(opts, run)
  } catch (error) {
    await run.outputs?.fail()
    throw error
  }
}

async function runBuild(opts: BuildOptions, run: { outputs?: OutputFiles }): Promise<BuildResult> {
  const config = resolveConfig(opts.config, opts.root)
  const bus = new BuildEventBus()
  for (const extension of config.extensions) extension.setup(bus)

  // Before any handler can write into the output folder.
  const outputs = await OutputFiles.load({
    root: opts.root,
    outDir: resolve(opts.root, config.outDir),
    tracked: opts.removeStale !== false,
  })
  await bus.emit('buildStarted', { config })
  const renderCacheBlocked = opts.renderCache?.requiresTrackedExtensions
    ? renderCacheBlocker(config, bus)
    : undefined
  const renderCache = renderCacheBlocked === undefined ? opts.renderCache : undefined

  const srcDir = resolve(opts.root, config.srcDir)
  const outDir = resolve(opts.root, config.outDir)
  const publicDir = resolve(opts.root, config.publicDir)
  await outputs.settle(outDir, srcDir, publicDir)
  run.outputs = outputs
  const hasPublicDir = await directoryExists(publicDir)
  // Undefined where the sources are in doubt, which a removal must not rest on.
  const listSources = async (): Promise<string | undefined> => {
    if ((await directoryExists(publicDir)) !== hasPublicDir || (!hasPublicDir && opts.config.publicDir !== undefined)) return undefined
    const pages = await pageState(srcDir, config.srcExclude)
    const publicFiles = hasPublicDir ? await publicState(publicDir) : []
    return JSON.stringify([pages, publicFiles])
  }
  let unreadLink: string | undefined
  const sourcesBefore = await listSources().catch((error: unknown) => {
    if (error instanceof UnreadLink) unreadLink = relative(opts.root, error.path).split(sep).join('/')
    return undefined
  })
  const publicFiles = hasPublicDir ? await copyDirectoryContents(publicDir, outDir, outputs) : []
  const assets: AssetManifest = {}
  const hashAssets = config.assets.hash
  await writeThemeCss({
    root: opts.root,
    outDir,
    css: config.theme.css,
    extraCss: config.theme.extraCss,
    manifest: assets,
    hash: hashAssets,
    outputs,
  })
  if (config.search !== false) await writeSearchScript(outDir, assets, hashAssets, outputs)
  await writeTableScrollScript(outDir, assets, hashAssets, outputs)
  await writeCodeCopyScript(outDir, assets, hashAssets, outputs)
  await writeOutlineScript(outDir, assets, hashAssets, outputs)
  await writeNavScript(outDir, assets, hashAssets, outputs)
  const islandUrls =
    Object.keys(config.islands).length === 0
      ? {}
      : await writeIslandAssets({
          root: opts.root,
          outDir,
          base: config.base,
          islands: config.islands,
          manifest: assets,
          hash: hashAssets,
          outputs,
        })

  const discovered = await discoverPages(srcDir, config.srcExclude, config.rewrites)
  const discoveredContent = await bus.emit('contentDiscovered', { pages: discovered })
  validateUniqueRoutes(discoveredContent.pages)
  const redirectPayload = await bus.emit('redirectsCollected', { pages: discoveredContent.pages, redirects: [] })
  const { pages, notFoundPage } = partitionNotFoundPage(discoveredContent.pages)
  const lastUpdated =
    shouldCollectLastUpdated(config)
      ? await collectLastUpdatedTimes(opts.root, srcDir, pages)
      : new Map<string, Date>()

  const extensions = await buildExtensionStack(config, opts.shiki ?? config.shiki, opts.root)
  const stack = (await bus.emit('rendererCreated', { extensions })).extensions

  const routes = new Set(pages.map((p) => p.route))
  await validateRouteManifest({
    root: opts.root,
    manifest: config.routeManifest,
    routes,
    redirects: redirectPayload.redirects,
  })
  const hasLinksToChange = !config.cleanUrls || pages.some((page) => page.route.includes('%'))
  const publicPaths = new Set(publicFiles.map((file) => `/${file}`))
  // Such a page is reached by its `.html` file.
  const linkedPages = new Set([...routes].filter((route) => !publicPaths.has(route)))
  const linkRoutes = hasLinksToChange ? { routes: linkedPages, cleanUrls: config.cleanUrls, digest: sha256([...linkedPages].sort().join('\n')) } : undefined
  const rendered: RenderedPage[] = []
  const metas = new Map<string, PageMeta>()
  for (const page of pages) {
    const locale = activeLocale(config, page.route)
    const meta = pageMeta(page)
    metas.set(page.srcPath, meta)
    const outline = meta.outlineLevels ?? locale.themeConfig.outline.level
    const renderContext: RenderContext = {
      extensions: stack,
      outlineLevels: renderOutlineLevels(outline),
      includeRoots: [srcDir, opts.root],
      base: config.base,
      linkRoutes,
      ...(config.carve.profile === undefined ? {} : { profile: config.carve.profile }),
    }
    const result =
      renderCache?.render(page, renderContext, () => renderPage(page, renderContext)) ??
      renderPage(page, renderContext)
    const after = await bus.emit('pageRendered', { rendered: result, html: result.html })
    rendered.push({ ...result, html: after.html })
  }

  const notFoundLocale = activeLocale(config, '/404')
  const notFoundSource = notFoundPage ?? builtInNotFoundPage(srcDir, notFoundLocale.labels.pageNotFound)
  const notFoundMeta = pageMeta(notFoundSource)
  const notFoundOutline = notFoundMeta.outlineLevels ?? notFoundLocale.themeConfig.outline.level
  const notFoundRendered = renderPage(notFoundSource, {
    extensions: stack,
    outlineLevels: renderOutlineLevels(notFoundOutline),
    includeRoots: [srcDir, opts.root],
    base: config.base,
    linkRoutes,
    ...(config.carve.profile === undefined ? {} : { profile: config.carve.profile }),
  })

  // The 404 page is written outside the normal loop but gets the same layout,
  // so a playground that only appears there still needs the runtime shipped.
  if ([...rendered, notFoundRendered].some((result) => result.html.includes('<carve-playground'))) {
    await writePlaygroundAssets(outDir, config.playground, assets, hashAssets, outputs)
  }

  const expandedConfig: CarvePressConfig = {
    ...config,
    themeConfig: {
      ...config.themeConfig,
      sidebar: expandSidebar(config.themeConfig.sidebar, rendered),
    },
    locales: Object.fromEntries(
      Object.entries(config.locales).map(([key, locale]) => [
        key,
        {
          ...locale,
          themeConfig:
            locale.themeConfig?.sidebar === undefined
              ? locale.themeConfig
              : {
                  ...locale.themeConfig,
                  sidebar: expandSidebar(locale.themeConfig.sidebar, rendered),
                },
        },
      ]),
    ),
  }

  validateNav(expandedConfig.themeConfig, routes)
  for (const prefix of Object.keys(expandedConfig.locales)) {
    validateNav(activeLocale(expandedConfig, prefix).themeConfig, routes)
  }
  validateCrossrefs(notFoundPage === undefined ? pages : [...pages, notFoundPage], opts.root, config.carve.lint)
  const published = { cleanUrls: config.cleanUrls, files: publicFiles }
  validateLinks(rendered, routes, config.ignoreDeadLinks, config.base, published)
  validateLinks([notFoundRendered], routes, config.ignoreDeadLinks, config.base, published)
  validatePageNavOverrides(
    rendered.map((result) => {
      const meta = metas.get(result.page.srcPath) ?? pageMeta(result.page)
      return {
        relPath: result.page.relPath,
        links: [
          meta.prev === false ? undefined : meta.prev?.link,
          meta.next === false ? undefined : meta.next?.link,
        ],
      }
    }),
    routes,
    config.ignoreDeadLinks,
  )

  const layouts = { ...LAYOUTS, ...config.layouts }
  const knownLayoutNames = Object.keys(layouts).sort().join(', ')
  const selectLayout = (result: RenderedPage) => {
    const layoutName =
      typeof result.page.frontmatter.layout === 'string' ? result.page.frontmatter.layout : 'doc'
    const layout = layouts[layoutName]
    if (layout === undefined) {
      throw new SourceError(
        result.page.relPath,
        1,
        1,
        `unknown layout "${layoutName}" (known layouts: ${knownLayoutNames})`,
      )
    }
    return layout
  }

  for (const result of rendered) {
    const locale = activeLocale(expandedConfig, result.page.route)
    const meta = metas.get(result.page.srcPath) ?? pageMeta(result.page)
    const sidebar = meta.sidebar ? resolveSidebar(result.page.route, locale.themeConfig.sidebar as Record<string, SidebarGroup[]>) : []
    const computed = resolvePrevNext(result.page.route, sidebar)
    const prev = meta.prev === false ? undefined : meta.prev ?? computed.prev
    const next = meta.next === false ? undefined : meta.next ?? computed.next
    const layout = selectLayout(result)
    const html = layout({
      config: expandedConfig,
      assets,
      islandUrls,
      rendered: result,
      sidebar,
      prev,
      next,
      lastUpdated: meta.lastUpdated ? lastUpdated.get(result.page.srcPath) : undefined,
      locale,
      themeConfig: locale.themeConfig,
      labels: locale.labels,
      meta,
      routes,
      linkedPages,
    })

    const outPath = resolve(outDir, outPathForRoute(result.page.route, config.cleanUrls))
    await mkdir(dirname(outPath), { recursive: true })
    await writeFile(outPath, html, 'utf8')
    outputs.add(outPath)
    await bus.emit('pageWritten', { rendered: result, outPath })
  }

  // Resolved against the expanded config: a generated sidebar group still
  // carries its `generate` marker before expansion, and the layout would crash
  // on a group with no items while writing 404.html.
  const expandedNotFoundLocale = activeLocale(expandedConfig, '/404')
  const notFoundHtml = selectLayout(notFoundRendered)({
    config: expandedConfig,
    assets,
    islandUrls,
    rendered: notFoundRendered,
    sidebar: resolveSidebar(
      notFoundRendered.page.route,
      expandedNotFoundLocale.themeConfig.sidebar as Record<string, SidebarGroup[]>,
    ),
    locale: expandedNotFoundLocale,
    themeConfig: expandedNotFoundLocale.themeConfig,
    labels: expandedNotFoundLocale.labels,
    meta: notFoundMeta,
    routes,
    linkedPages,
  })
  const notFoundOutPath = resolve(outDir, '404.html')
  await mkdir(dirname(notFoundOutPath), { recursive: true })
  await writeFile(notFoundOutPath, notFoundHtml, 'utf8')
  outputs.add(notFoundOutPath)

  await bus.emit('buildCompleted', { rendered, outDir, lastUpdated, outputs })
  if (opts.writeManifest !== false) {
    await writeRouteManifest(opts.root, config.routeManifest, routes)
  }
  const { removed, error: outputListError } = await outputs.finish(async () => pages.length > 0 && sourcesBefore !== undefined && (await listSources()) === sourcesBefore)
  const renderStats = renderCache?.stats ?? { rendered: rendered.length, reused: 0 }
  return {
    rendered,
    outDir,
    routes: [...routes],
    renderStats: { ...renderStats },
    ...(renderCacheBlocked === undefined ? {} : { renderCacheBlocked }),
    removed,
    ...(unreadLink === undefined || opts.removeStale === false ? {} : { unreadLink }),
    ...(outputListError === undefined ? {} : { outputListError }),
  }
}
