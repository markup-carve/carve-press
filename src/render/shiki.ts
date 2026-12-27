import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { bundledLanguages, bundledLanguagesAlias, createHighlighter, type Highlighter } from 'shiki'
import type { LanguageRegistration, ShikiTransformer, ThemedToken } from 'shiki'
import {
  transformerNotationDiff,
  transformerNotationErrorLevel,
  transformerNotationFocus,
  transformerNotationHighlight,
  transformerNotationWordHighlight,
} from '@shikijs/transformers'
import { diffCodeTransformer } from '@markup-carve/carve-grammars/shiki/diff'
import { carveLightTheme, carveDarkTheme, extendTheme } from '@markup-carve/carve-grammars/shiki/themes'
import { AST_VERSION, render, type Attrs as EngineAttrs, type CodeBlockNode, type DocumentNode, type Node, type ReadonlyNode } from '@markup-carve/carve'
import type { ShikiLanguage } from '../config.js'
import { fenceContent } from './fence.js'
import { syntaxPalette } from './syntax-palette.js'
import type { PressExtension } from './press-extension.js'

/** Attributes as this module reads them: key/value pairs keyed by name, in authored order. */
export interface Attrs {
  id?: string
  classes?: string[]
  keyValues?: Record<string, string>
  order?: string[]
}

export interface ShikiRenderContext {
  renderAttrs(attrs: Attrs | undefined): string
  escapeHtml(value: string): string
  escapeAttr(value: string): string
}

function toEngineAttrs(attrs: Attrs): EngineAttrs {
  const keyValues = Object.entries(attrs.keyValues ?? {})
  return {
    ...(attrs.id === undefined ? {} : { id: attrs.id }),
    ...(attrs.classes === undefined || attrs.classes.length === 0 ? {} : { classes: attrs.classes }),
    ...(keyValues.length === 0 ? {} : { keyValues }),
  }
}

/**
 * The engine writes the attribute string, so its dangerous-name and URL-policy
 * filtering stays the single source of truth for highlighted blocks too.
 */
const engineContext: ShikiRenderContext = {
  renderAttrs(attrs) {
    if (attrs === undefined) return ''
    const engine = toEngineAttrs(attrs)
    if (Object.keys(engine).length === 0) return ''
    const doc = {
      type: 'document',
      astVersion: AST_VERSION,
      children: [{ type: 'paragraph', attrs: engine, children: [{ type: 'text', value: 'x' }] }],
    } as unknown as DocumentNode
    return /^<p([^>]*)>/.exec(render(doc, { sections: false }))?.[1] ?? ''
  },
  escapeHtml: (value) => escapeHtml(value),
  escapeAttr: (value) => escapeAttr(value),
}

function plainText(nodes: readonly ReadonlyNode<Node>[] | undefined): string {
  let out = ''
  for (const node of nodes ?? []) {
    const value = (node as { value?: unknown }).value
    if (typeof value === 'string') out += value
    out += plainText((node as { children?: readonly ReadonlyNode<Node>[] }).children)
  }
  return out
}

function localAttrs(attrs: ReadonlyNode<EngineAttrs> | undefined, title: string | undefined): Attrs | undefined {
  const keyValues: Record<string, string> = {}
  const order: string[] = []
  if (title !== undefined) {
    keyValues.title = title
    order.push('title')
  }
  for (const [key, value] of attrs?.keyValues ?? []) {
    if (!order.includes(key)) order.push(key)
    keyValues[key] = value
  }
  if (attrs === undefined && title === undefined) return undefined
  return {
    ...(attrs?.id === undefined ? {} : { id: attrs.id }),
    ...(attrs?.classes === undefined ? {} : { classes: [...attrs.classes] }),
    keyValues,
    order,
  }
}

function paletteRules(colors: typeof syntaxPalette.light | typeof syntaxPalette.dark) {
  const rule = (scope: string | string[], foreground: string, fontStyle?: 'bold' | 'italic') => ({
    scope,
    settings: { foreground, ...(fontStyle === undefined ? {} : { fontStyle }) },
  })
  return [
    rule('fenced_code.block.language', colors.language, 'bold'),
    rule(['punctuation.definition.fenced', 'punctuation.definition.raw'], colors.muted),
    rule(['punctuation.definition.list.unnumbered', 'punctuation.definition.list.numbered', 'punctuation.definition.list'], colors.list, 'bold'),
    rule(['punctuation.definition.list.definition', 'entity.name.tag.definition.term', 'punctuation.definition.list.continuation'], colors.definition, 'bold'),
    rule('punctuation.definition.checkbox', colors.muted),
    rule(['constant.language.checkbox', 'constant.language.checkbox.done'], colors.task, 'bold'),
    rule(['entity.name.abbreviation', 'constant.other.raw.format'], colors.language, 'bold'),
    rule('punctuation.definition.caption', colors.captionMarker, 'bold'),
    rule('markup.caption', colors.captionText, 'italic'),
  ]
}

const sharedLightTheme = extendTheme(carveLightTheme, paletteRules(syntaxPalette.light))
const sharedDarkTheme = extendTheme(carveDarkTheme, paletteRules(syntaxPalette.dark))

export interface ShikiOptions {
  langs: ShikiLanguage[]
  themes: { light: string; dark: string }
  lineNumbers?: boolean | number
}

export type ShikiHighlightCallback = (
  code: string,
  lang: string | undefined,
  attrs?: Attrs,
  ctx?: ShikiRenderContext,
  figureAttrs?: Attrs,
) => string

const require = createRequire(import.meta.url)
function grammarsTextMate(file: string): LanguageRegistration {
  return JSON.parse(
    readFileSync(require.resolve(`@markup-carve/carve-grammars/textmate/${file}`), 'utf8'),
  ) as LanguageRegistration
}
const carveGrammar = grammarsTextMate('carve.tmLanguage.json')
/**
 * Carve's own csv/tsv grammars scope the separator and quoted fields, which
 * Shiki's bundled csv/tsv do not. The Carve grammar embeds them by scope name
 * (`text.csv.carve`), so they load with it and also answer top-level fences.
 */
const delimitedGrammars: Record<string, LanguageRegistration> = {
  csv: { ...grammarsTextMate('csv.tmLanguage.json'), name: 'csv' },
  tsv: { ...grammarsTextMate('tsv.tmLanguage.json'), name: 'tsv' },
}
const SPECIAL_LANGS = new Set(['ansi', 'text', 'plaintext', 'txt'])
/** Fence languages that mean "no highlighting", so rendering plain is correct. */
const PLAIN_TEXT_LANGS = new Set(['text', 'plaintext', 'txt'])
const highlighterCache = new Map<string, Promise<Highlighter>>()
/**
 * Fence attributes that tell this renderer what to do. They are consumed
 * here, so they must not survive onto the `<pre>` as authoring debris.
 */
const RENDER_DIRECTIVE_KEYS = ['title', 'hl', 'start']
const RENDER_DIRECTIVE_CLASSES = ['line-numbers', 'no-line-numbers']
const FIGURE_DIRECTIVE_KEYS = ['hl', 'start']
const FIGURE_DIRECTIVE_CLASSES = [...RENDER_DIRECTIVE_CLASSES, 'diff']
/** C2-H-211: the line options a captioned code block keeps on its `<pre>`. */
const LINE_OPTION_CLASSES = ['line-numbers']
const LINE_OPTION_KEYS = ['data-line-start', 'data-highlight']
/** Shiki's own `[!code ...]` notation handling, in the order it documents. */
const NOTATION_TRANSFORMERS = [
  transformerNotationDiff,
  transformerNotationHighlight,
  transformerNotationFocus,
  transformerNotationErrorLevel,
  transformerNotationWordHighlight,
]

type JsonLike = null | boolean | number | string | JsonLike[] | { [key: string]: JsonLike | undefined }

function shikiLanguageName(lang: ShikiLanguage): string {
  return typeof lang === 'string' ? lang : lang.name
}

function stableJson(value: unknown): string {
  if (typeof value === 'undefined') return '"__undefined__"'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`
  const record = value as Record<string, JsonLike | undefined>
  return `{${Object.keys(record)
    .sort()
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(',')}}`
}

function shikiLanguageCacheKey(lang: ShikiLanguage): string {
  if (typeof lang === 'string') return `bundled:${lang}`
  return `registration:${lang.name}:${stableJson(lang)}`
}

function highlighterCacheKey(opts: ShikiOptions): string {
  return JSON.stringify({
    langs: [...new Map(opts.langs.map((lang) => [shikiLanguageName(lang), shikiLanguageCacheKey(lang)])).values()].sort(),
    themes: [opts.themes.light, opts.themes.dark],
  })
}

/**
 * Per pass over a line, of which Shiki makes several, in wall-clock time. Shiki's own 500 ms can pass on a busy machine, and the rest of the
 * line then loses its colors. A limit has to stay, so that no grammar can hold up a build forever.
 */
const LINE_TIME_LIMIT_MS = 10_000

const cutShort = new Set<string>()

/** The languages of code that reached the time limit since the last call. */
export function takeCutShort(): string[] {
  const langs = [...cutShort]
  cutShort.clear()
  return langs
}

/** Shiki drops the grammar's word that it stopped early and sets no limit where it reads scopes, so both happen at the grammar itself. */
function reportCutShort(highlighter: Highlighter): Highlighter {
  for (const grammar of new Set(highlighter.getLoadedLanguages().map((lang) => highlighter.getLanguage(lang)))) {
    const report = <T extends { stoppedEarly: boolean }>(result: T): T => {
      if (result.stoppedEarly) cutShort.add(grammar.name)
      return result
    }
    const tokenize = grammar.tokenizeLine2.bind(grammar)
    grammar.tokenizeLine2 = (...args) => report(tokenize(...args))
    const readScopes = grammar.tokenizeLine.bind(grammar)
    grammar.tokenizeLine = (line, state, limit = LINE_TIME_LIMIT_MS) => {
      const result = report(readScopes(line, state, limit))
      if (!result.stoppedEarly) return result
      // Shiki fails where these tokens end before the line or across the colored ones; single characters always fit.
      let next = 0
      const tokens = Array.from({ length: line.length }, (_, at) => {
        while (next < result.tokens.length && result.tokens[next]!.endIndex <= at) next += 1
        // The part that was not read has no scopes, so a comment there does not count as a string.
        return { startIndex: at, endIndex: at + 1, scopes: result.tokens[next]?.scopes ?? [] }
      })
      return { ...result, tokens }
    }
  }
  return highlighter
}

function getCachedHighlighter(opts: ShikiOptions): Promise<Highlighter> {
  const key = highlighterCacheKey(opts)
  const cached = highlighterCache.get(key)
  if (cached !== undefined) return cached

  const highlighter = createHighlighter({
    langs: languageRegistrations(opts.langs),
    themes: [
      opts.themes.light === 'github-light' ? sharedLightTheme : opts.themes.light,
      opts.themes.dark === 'github-dark' ? sharedDarkTheme : opts.themes.dark,
    ],
  }).then(reportCutShort).catch((error: unknown) => {
    highlighterCache.delete(key)
    throw error
  })
  highlighterCache.set(key, highlighter)
  return highlighter
}

export function clearHighlighterCache(): void {
  for (const highlighter of highlighterCache.values()) {
    void highlighter.then((instance) => instance.dispose()).catch(() => {})
  }
  highlighterCache.clear()
}

export function highlighterCacheSizeForTest(): number {
  return highlighterCache.size
}

function isKnownShikiLanguage(lang: string): boolean {
  return lang in bundledLanguages || lang in bundledLanguagesAlias || SPECIAL_LANGS.has(lang)
}

function languageRegistrations(langs: ShikiLanguage[]): (string | LanguageRegistration)[] {
  const registrations: (string | LanguageRegistration)[] = []
  const merged = new Map<string, ShikiLanguage>()
  for (const lang of langs) {
    merged.set(shikiLanguageName(lang), lang)
  }
  const delimited = new Set<string>()
  for (const lang of merged.values()) {
    if (typeof lang !== 'string') {
      registrations.push(lang)
    } else if (lang === 'carve' || lang === 'crv') {
      registrations.push(carveGrammar)
      delimited.add('csv').add('tsv')
    } else if (lang in delimitedGrammars) {
      delimited.add(lang)
    } else if (isKnownShikiLanguage(lang)) {
      registrations.push(lang)
    }
  }
  for (const name of delimited) {
    // A registration object the user supplied under this name wins.
    if (typeof merged.get(name) === 'object') continue
    const grammar = delimitedGrammars[name]
    if (grammar !== undefined) registrations.push(grammar)
  }
  return registrations
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;')
}

/**
 * Render an unhighlighted `<pre>`, matching the core renderer's own
 * `code_block` shape: fence attrs (and a quoted header, which the parser
 * already resolves into `attrs.keyValues.title`) go on `<pre>`, the
 * `language-*` class goes on `<code>`. Reuses `ctx.renderAttrs` so the same
 * dangerous-attribute-name and dangerous-URL-scheme filtering the core
 * renderer applies stays the single source of truth here too.
 */
function cloneAttrsWithout(attrs: Attrs | undefined, keys: string[], classes: string[] = []): Attrs | undefined {
  if (attrs === undefined) return undefined
  const keyValues = attrs.keyValues === undefined ? undefined : { ...attrs.keyValues }
  for (const key of keys) delete keyValues?.[key]
  const nextClasses = attrs.classes?.filter((className) => !classes.includes(className))
  const order = attrs.order?.filter((slot) => !keys.includes(slot))
  return {
    ...attrs,
    ...(keyValues === undefined ? {} : { keyValues }),
    ...(nextClasses === undefined ? {} : { classes: nextClasses }),
    ...(order === undefined ? {} : { order }),
  }
}

function plainHighlightedBlock(content: string, lang: string | undefined, highlightedLines: Set<number> = new Set()): string {
  const cls = lang !== undefined && lang !== '' ? ` class="language-${escapeAttr(lang)}"` : ''
  const lines = content.split('\n')
  const rendered = lines
    .map((line, index) => {
      const lineNo = index + 1
      const lineClass = highlightedLines.has(lineNo) ? ' class="line highlighted"' : ' class="line"'
      return `<span${lineClass}>${escapeHtml(line)}</span>`
    })
    .join('\n')
  return `<pre><code${cls}>${rendered}\n</code></pre>`
}

function plainHighlightedBlockWithAttrs(
  content: string,
  lang: string | undefined,
  attrs: Attrs | undefined,
  highlightedLines: Set<number>,
  ctx: ShikiRenderContext | undefined,
): string {
  const html = plainHighlightedBlock(content, lang, highlightedLines)
  return ctx === undefined ? html : mergeAttrsIntoPre(html, attrs, ctx)
}

function isShikiBlock(html: string): boolean {
  const openTag = /^<pre(?:\s[^>]*)?>/.exec(html)?.[0] ?? ''
  return /(^| )class="[^"]*\bshiki\b/.test(openTag)
}

function isCodeBlockWrapper(html: string): boolean {
  const openTag = /^<div(?:\s[^>]*)?>/.exec(html)?.[0] ?? ''
  return /(^| )class="[^"]*\bcode-block\b/.test(openTag)
}

/**
 * Splice Carve's own fence attributes into the `<pre>` tag Shiki serialized,
 * merging into Shiki's own `class` rather than replacing it (so `shiki
 * shiki-themes ...` survives alongside an author's `{.foo}`).
 *
 * This works on the final HTML string rather than Shiki's hast tree (via its
 * `pre(hast)` transformer hook): Shiki's hast serializer re-escapes whatever
 * lands in `hast.properties`, so feeding it the already-escaped string from
 * `ctx.renderAttrs` would double-escape, and rebuilding raw attribute values
 * from `node.attrs` directly would mean reimplementing `renderAttrs`'s
 * dangerous-attribute-name and dangerous-URL-scheme filtering a second time.
 * Splicing the pre-rendered, already-sanitized string keeps that filtering
 * as the single source of truth and needs no re-escaping.
 *
 * Every branch below appends the Carve attribute string somewhere in the
 * tag -- never drops it -- even if Shiki's own `class=` attribute is absent
 * or not found where expected, so an unexpected Shiki output shape mangles
 * formatting at worst, not silently loses authored metadata.
 */
function mergeAttrsIntoPre(html: string, attrs: Attrs | undefined, ctx: ShikiRenderContext): string {
  const attrString = ctx.renderAttrs(attrs)
  if (attrString === '') return html
  const tagEnd = html.indexOf('>')
  const openTag = html.slice(0, tagEnd)
  const afterTag = html.slice(tagEnd)
  const carveClassMatch = /(^| )class="([^"]*)"/.exec(attrString)
  if (carveClassMatch === null) {
    return openTag + attrString + afterTag
  }
  const extraClass = carveClassMatch[2] ?? ''
  const remainder =
    attrString.slice(0, carveClassMatch.index) + attrString.slice(carveClassMatch.index + carveClassMatch[0].length)
  const shikiClassMatch = /class="([^"]*)"/.exec(openTag)
  const mergedTag =
    shikiClassMatch !== null
      ? openTag.slice(0, shikiClassMatch.index) +
        `class="${shikiClassMatch[1] ?? ''} ${extraClass}"` +
        openTag.slice(shikiClassMatch.index + shikiClassMatch[0].length)
      : `${openTag} class="${extraClass}"`
  return mergedTag + remainder + afterTag
}

function attrsKeyValues(attrs: Attrs | undefined): Record<string, string> {
  return attrs?.keyValues ?? {}
}

function parseHighlightLines(value: string | undefined, warned: Set<string>): Set<number> {
  const lines = new Set<number>()
  if (value === undefined || value.trim() === '') return lines

  let malformed = false
  for (const part of value.split(',')) {
    const token = part.trim()
    const single = /^(\d+)$/.exec(token)
    if (single !== null) {
      lines.add(Number(single[1]))
      continue
    }

    const range = /^(\d+)-(\d+)$/.exec(token)
    if (range !== null) {
      const start = Number(range[1])
      const end = Number(range[2])
      if (start <= end) {
        for (let line = start; line <= end; line++) lines.add(line)
        continue
      }
    }

    malformed = true
  }

  if (malformed && !warned.has(value)) {
    warned.add(value)
    console.warn(`carve-press: malformed code fence hl="${value}" ignored. Use 1-based lines and ranges like hl="1,3-5".`)
  }

  return lines
}

/**
 * The figure attributes of the next captioned block with this content. Inside
 * the figure the block keeps exactly its line options (C2-H-063), so a block
 * whose attributes are anything else is another, uncaptioned block.
 */
function captionedAttrs(queue: Attrs[] | undefined, own: ReadonlyNode<EngineAttrs> | undefined): Attrs | undefined {
  const next = queue?.[0]
  if (next === undefined) return undefined
  const lineClasses = (next.classes ?? []).filter((name) => LINE_OPTION_CLASSES.includes(name))
  const linePairs = Object.entries(next.keyValues ?? {}).filter(([key]) => LINE_OPTION_KEYS.includes(key))
  const classes = own?.classes ?? []
  const pairs = own?.keyValues ?? []
  const same = own?.id === undefined && classes.length === lineClasses.length &&
    classes.every((name) => lineClasses.includes(name)) && pairs.length === linePairs.length &&
    pairs.every(([key, value]) => next.keyValues?.[key] === value && LINE_OPTION_KEYS.includes(key))
  return same ? queue!.shift() : undefined
}

/**
 * A captioned fence's attribute line belongs to the figure (PART 9 §4b,
 * markup-carve/carve#2370), so the render directives are read from there too.
 */
function withFigureDirectives(attrs: Attrs | undefined, figureAttrs: Attrs | undefined): Attrs | undefined {
  if (figureAttrs === undefined) return attrs
  const figureClasses = (figureAttrs.classes ?? []).filter((className) => FIGURE_DIRECTIVE_CLASSES.includes(className))
  const figureKeyValues = Object.fromEntries(
    Object.entries(figureAttrs.keyValues ?? {}).filter(([key]) => FIGURE_DIRECTIVE_KEYS.includes(key)),
  )
  return {
    ...attrs,
    classes: [...new Set([...(attrs?.classes ?? []), ...figureClasses])],
    keyValues: { ...figureKeyValues, ...attrs?.keyValues },
  }
}

function lineNumberStart(opts: ShikiOptions, attrs: Attrs | undefined): number | undefined {
  const classes = attrs?.classes ?? []
  if (classes.includes('no-line-numbers')) return undefined
  const start = attrsKeyValues(attrs).start
  if (classes.includes('line-numbers')) return startNumber(start) ?? 1
  if (typeof opts.lineNumbers === 'number') return startNumber(start) ?? opts.lineNumbers
  if (opts.lineNumbers === true) return startNumber(start) ?? 1
  return undefined
}

function startNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const parsed = Number(value)
  return Number.isInteger(parsed) ? parsed : undefined
}

function addClass(classes: unknown, className: string): string {
  const values = Array.isArray(classes) ? classes.map(String) : typeof classes === 'string' ? classes.split(/\s+/) : []
  if (!values.includes(className)) values.push(className)
  return values.join(' ')
}

function lineHighlightTransformer(lines: Set<number>): ShikiTransformer {
  return {
    name: 'carve-press-line-highlight',
    line(hast, line) {
      if (!lines.has(line)) return
      hast.properties.class = addClass(hast.properties.class, 'highlighted')
    },
  }
}

type HastNode = Parameters<NonNullable<ShikiTransformer['code']>>[0]['children'][number]

function hastText(node: HastNode): string {
  if (node.type === 'text') return node.value
  return node.type === 'element' ? node.children.map(hastText).join('') : ''
}

/** The notation transformers' own record: `info` is the comment's opener, its text without consumed notation, and its closer. */
interface NotationComment {
  info: [string, string, string | undefined]
  token: HastNode
  isJsxStyle: boolean
}

function isString(token: ThemedToken): boolean {
  const scopes = (token.explanation ?? []).flatMap((part) => part.scopes.map(({ scopeName }) => scopeName))
  if (scopes.some((name) => name.startsWith('comment'))) return false
  return /^\s*["']/.test(token.content) || scopes.some((name) => name.startsWith('string'))
}

/** The highlighter takes a mark at the end of the remaining comment for an empty comment, as in `50%` or `C#`. */
function droppedMark(body: string, left: string): string {
  const rest = body.replace(/\[!code (?:\\\]|[^\]])+\]/g, (notation) => (left.includes(notation) ? notation : ''))
  const mark = /(?<=\S)(?<![;%/-])(\/\/|["'#]|;{1,2}|%{1,2}|--)$/.exec(rest.trimEnd())?.[1] ?? ''
  return left.trimEnd().endsWith(mark) ? '' : mark
}

function copiedLine(authored: string, tokens: { node: HastNode; text: string }[], comments: Map<HastNode, NotationComment>): string {
  const parts = tokens.map(({ text }) => text)
  let changed = false
  tokens.forEach(({ node, text }, index) => {
    const comment = comments.get(node)
    if (comment === undefined) return
    const [open, left, close = ''] = comment.info
    if (open.trim().length + left.length + close.trim().length >= text.trim().length) return
    changed = true
    const space = /^\s*/.exec(text)![0]
    const body = text.trim().slice(open.trim().length, close === '' ? undefined : -close.trim().length)
    parts[index] = left === '' ? space : `${space}${open.trim()}${left}${droppedMark(body, left)}${close}`
    if (left !== '' || !comment.isJsxStyle) return
    parts[index - 1] = /^\s*/.exec(tokens[index - 1]!.text)![0]
    parts[index] = ''
    parts[index + 1] = ''
  })
  return changed ? parts.join('').trimEnd() : authored
}

/**
 * The copy payload is the authored code without the notation the highlighter
 * consumed; notation in a string is code.
 */
function copyPayload(source: string): { before: ShikiTransformer; after: ShikiTransformer; text(): string } {
  let lines: { node: HastNode; text: string }[][] = []
  let payload = source
  const strings = new Set<HastNode>()
  return {
    before: {
      name: 'carve-press-copy-authored',
      span(node, _line, _col, _lineElement, token) {
        if (isString(token)) strings.add(node)
      },
      code(code) {
        lines = code.children.flatMap((line) =>
          line.type === 'element' ? [line.children.map((node) => ({ node, text: hastText(node) }))] : [],
        )
      },
    },
    after: {
      name: 'carve-press-copy-consumed',
      code(code) {
        const data = code.data as { _shiki_notation?: NotationComment[] } | undefined
        const comments = new Map((data?._shiki_notation ?? []).filter((comment) => !strings.has(comment.token)).map((comment) => [comment.token, comment]))
        payload = source
          .split('\n')
          .map((text, index) => copiedLine(text, lines[index] ?? [], comments))
          .join('\n')
      },
    },
    text: () => payload,
  }
}

/**
 * Inline rather than a font or a sprite: the button has to render correctly on
 * the first paint of a static page with no runtime.
 */
const COPY_ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="9" rx="1.5"/><path d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h1"/></svg>'
const CHECK_ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5 6.5 12 13 4.5"/></svg>'

function wrapCodeBlock(opts: {
  html: string
  /** What the copy button copies. */
  content: string
  lang: string | undefined
  title?: string
  lineStart?: number
  ctx?: ShikiRenderContext
}): string {
  const escapeText = opts.ctx?.escapeHtml ?? escapeHtml
  const escapeValue = opts.ctx?.escapeAttr ?? escapeAttr
  const classes = ['code-block']
  const style = opts.lineStart === undefined ? '' : ` style="--code-block-line-start: ${opts.lineStart - 1}"`
  if (opts.lineStart !== undefined) classes.push('code-block--line-numbers')
  const langAttr = opts.lang === undefined || opts.lang === '' ? '' : ` data-lang="${escapeValue(opts.lang)}"`
  const title = opts.title === undefined ? '' : `<div class="code-block__title">${escapeText(opts.title)}</div>`
  return `<div class="${classes.join(' ')}"${langAttr}${style}>${title}<button class="code-block__copy" type="button" aria-label="Copy code"><span class="code-block__copy-icon" aria-hidden="true">${COPY_ICON}</span><span class="code-block__copy-check" aria-hidden="true">${CHECK_ICON}</span></button><template data-code-block-copy>${escapeText(
    opts.content,
  )}</template>${opts.html}</div>`
}

/**
 * Highlight fenced code as a Carve extension rather than a post-pass over
 * rendered HTML, so the engine stays the only thing that produces markup.
 *
 * Dual-theme output uses Shiki's CSS-variable mode: the light theme lands in
 * inline `color`, the dark one in `--shiki-dark`, and the site stylesheet flips
 * between them. That gives dark-mode code with no second render.
 */
export async function createShikiHighlighter(opts: ShikiOptions): Promise<ShikiHighlightCallback> {
  const highlighter: Highlighter = await getCachedHighlighter(opts)
  const loaded = new Set(highlighter.getLoadedLanguages())
  const warned = new Set<string>()
  const warnedHl = new Set<string>()
  const baseTransformers = NOTATION_TRANSFORMERS.map((create) => create())

  return (content, lang, attrs, ctx, figureAttrs) => {
    const title = attrsKeyValues(attrs).title
    const renderedAttrs = cloneAttrsWithout(attrs, RENDER_DIRECTIVE_KEYS, RENDER_DIRECTIVE_CLASSES)
    const directives = withFigureDirectives(attrs, figureAttrs)
    const highlightedLines = parseHighlightLines(attrsKeyValues(directives).hl, warnedHl)
    const lineStart = lineNumberStart(opts, directives)
    if (lang === undefined || lang === '') {
      return wrapCodeBlock({
        html: plainHighlightedBlockWithAttrs(content, lang, renderedAttrs, highlightedLines, ctx),
        content,
        lang,
        title,
        lineStart,
        ctx,
      })
    }
    // A plain-text fence is already what the author asked for. Shiki never
    // reports these from getLoadedLanguages(), so without this they fall
    // into the branch below and warn about a language nobody needs to add.
    if (PLAIN_TEXT_LANGS.has(lang)) {
      return wrapCodeBlock({
        html: plainHighlightedBlockWithAttrs(content, lang, renderedAttrs, highlightedLines, ctx),
        content,
        lang,
        title,
        lineStart,
        ctx,
      })
    }
    if (!loaded.has(lang)) {
      // Warn once per language: a 42-page site would otherwise print the
      // same line hundreds of times and bury it.
      if (!warned.has(lang)) {
        warned.add(lang)
        console.warn(
          `carve-press: fence language "${lang}" is not registered with Shiki; rendering it plain. Add it to config.shiki.langs.`,
        )
      }
      return wrapCodeBlock({
        html: plainHighlightedBlockWithAttrs(content, lang, renderedAttrs, highlightedLines, ctx),
        content,
        lang,
        title,
        lineStart,
        ctx,
      })
    }
    // A `{.diff}` block attribute keeps the language highlighting and presents
    // the leading +/-/space as diff markers. A fresh transformer per block: it
    // captures that block's markers while Shiki tokenizes. The cast bridges the
    // grammars' Shiki 4 typings to Shiki 1; the hooks it uses exist in both.
    const isLanguageDiff = directives?.classes?.includes('diff') === true
    const copy = copyPayload(content)
    const html = highlighter.codeToHtml(content, {
      lang,
      themes: { light: opts.themes.light, dark: opts.themes.dark },
      defaultColor: 'light',
      tokenizeTimeLimit: LINE_TIME_LIMIT_MS,
      // The scopes tell a string from a comment; they cost a second tokenization.
      ...(content.includes('[!code') ? { includeExplanation: 'scopeName' as const } : {}),
      transformers: [
        copy.before,
        ...baseTransformers,
        lineHighlightTransformer(highlightedLines),
        ...(isLanguageDiff ? [diffCodeTransformer() as unknown as ShikiTransformer] : []),
        copy.after,
      ],
    })
    return wrapCodeBlock({
      html: ctx === undefined ? html : mergeAttrsIntoPre(html, renderedAttrs, ctx),
      content: copy.text(),
      lang,
      title,
      lineStart,
      ctx,
    })
  }
}

export function createShikiExtensionFromHighlighter(highlight: ShikiHighlightCallback): PressExtension {
  // The engine writes a captioned block's attributes on its <figure> and hands
  // the renderer the bare block, so a transform queues them in document order.
  const captioned = new Map<string, Attrs[]>()
  const keyOf = (node: ReadonlyNode<CodeBlockNode>) => `${node.syntax ?? ''}\0${node.value}`
  const collect = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const entry of value) collect(entry)
      return
    }
    const node = value as Partial<CodeBlockNode> & { type?: string }
    if (node.type === 'code_block' && node.caption !== undefined && node.attrs !== undefined) {
      const key = keyOf(node as CodeBlockNode)
      const list = captioned.get(key) ?? []
      list.push(localAttrs(node.attrs, undefined)!)
      captioned.set(key, list)
    }
    for (const [key, child] of Object.entries(value)) if (key !== 'pos' && key !== 'attrs') collect(child)
  }
  return {
    name: 'shiki',
    beginPage: () => captioned.clear(),
    transforms: [
      {
        name: 'carve-press.shiki-captions',
        transform(doc: DocumentNode): DocumentNode {
          collect(doc.children)
          return doc
        },
      },
    ],
    codeBlockRenderer(node: ReadonlyNode<CodeBlockNode>) {
      const lang = node.syntax
      const content = fenceContent(node.value)
      const title = node.title === undefined ? undefined : plainText(node.title)
      const figureAttrs = captionedAttrs(captioned.get(keyOf(node)), node.attrs)
      const own = localAttrs(node.attrs, title)
      const ctx = engineContext
      const html = highlight(content, lang, own, ctx, figureAttrs)
      if (isCodeBlockWrapper(html)) return html
      const renderedAttrs = cloneAttrsWithout(own, RENDER_DIRECTIVE_KEYS, RENDER_DIRECTIVE_CLASSES)
      const pre = isShikiBlock(html)
        ? mergeAttrsIntoPre(html, renderedAttrs, ctx)
        : plainHighlightedBlockWithAttrs(content, lang, renderedAttrs, new Set(), ctx)
      return wrapCodeBlock({ html: pre, content, lang, title: attrsKeyValues(own).title, ctx })
    },
  }
}

export async function createShikiExtension(opts: ShikiOptions): Promise<PressExtension> {
  return createShikiExtensionFromHighlighter(await createShikiHighlighter(opts))
}
