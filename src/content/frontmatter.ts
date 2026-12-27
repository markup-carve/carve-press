import { parse } from '@markup-carve/carve'
import { SourceError } from '../errors.js'
import { LineCounter, parseDocument } from 'yaml'

/** Mirrors the engine's frontmatter recognition so both agree on what is metadata. */
const RE_OPEN = /^---(?: ?[A-Za-z0-9]+)?\s*$/
const RE_CLOSE = /^---\s*$/
const RE_TYPED_OPEN = /^--- ?[A-Za-z0-9]+\s*$/
const RE_ATTRIBUTE_START = /^[ \t]*\{/
const RE_BODY_SUSPECT = /^\uFEFF?[ \t]*(?:---|\{)/
/** Formats the YAML parser reads: YAML itself and JSON, which is YAML. */
export const READABLE_FRONTMATTER = new Set(['', 'yaml', 'json'])

export interface FrontmatterSplit {
  data: Record<string, unknown>
  body: string
  /** 1-based line in the original file where `body` starts. */
  bodyStartLine: number
}

/** Lines `from` through the next closing `---` (or to the first blank line when none closes), for a bounded engine probe. */
function probeEnd(lines: string[], from: number): number {
  const close = lines.findIndex((line, i) => i > from && RE_CLOSE.test(line))
  if (close !== -1) return close + 1
  const blank = lines.findIndex((line, i) => i > from && line.trim() === '')
  return blank === -1 ? lines.length : blank
}

/** Rejoins probe lines with the line feeds they had, so a CRLF line keeps its ending. */
function probe(lines: string[], from: number, to: number): ReturnType<typeof parse> {
  const text = lines.slice(from, to).join('\n')
  return parse(to < lines.length ? `${text}\n` : text)
}

function leadingFrontmatter(tree: ReturnType<typeof parse>): { endLine: number } | undefined {
  const node = tree.children[0]
  return node?.type === 'frontmatter' && node.pos?.startLine === 1 ? { endLine: node.pos.endLine } : undefined
}

/**
 * 0-based line of the frontmatter opener, or -1. Attribute lines from line 1
 * may stand above a typed opener (C2-B-233); that rare shape is left to the
 * engine rather than mirrored, since attribute syntax is the engine's. The
 * engine sees only those lines through the closer, never the whole page.
 */
function openerLine(lines: string[]): number {
  if (RE_OPEN.test(lines[0]!)) return 0
  if (!RE_ATTRIBUTE_START.test(lines[0]!)) return -1
  // Attribute lines are single lines, so the opener is the first line after the run.
  const opener = lines.findIndex((line) => !RE_ATTRIBUTE_START.test(line))
  if (opener === -1 || !RE_TYPED_OPEN.test(lines[opener]!)) return -1
  return leadingFrontmatter(probe(lines, 0, probeEnd(lines, opener))) === undefined ? -1 : opener
}

/**
 * The body is rendered on its own, so a fence on its first line would open
 * frontmatter there although the whole document reads it as text. Only the
 * engine knows its opener grammar, so it decides when the line looks like one.
 */
function bodyOpensFrontmatter(lines: string[], close: number): boolean {
  const first = close + 1
  if (!RE_BODY_SUSPECT.test(lines[first] ?? '')) return false
  const opener = lines.findIndex((line, i) => i >= first && !RE_ATTRIBUTE_START.test(line.replace(/^\uFEFF/, '')))
  if (opener === -1) return false
  // Whether a line opens a block is decided by the lines up to it, so the probes stop at the opener.
  if (leadingFrontmatter(probe(lines, first, opener + 1)) === undefined) return false
  const next = probe(lines, 0, opener + 1).children[1]
  return !(next?.type === 'frontmatter' && next.pos?.startLine === first + 1)
}

/**
 * Split leading frontmatter off a Carve document.
 */
export function splitFrontmatter(source: string, srcPath = '<input>'): FrontmatterSplit {
  // The engine skips a byte order mark, so line 1 is matched without it.
  const lines = source.replace(/^\uFEFF/, '').split('\n')
  const open = openerLine(lines)
  if (open === -1) {
    return { data: {}, body: source, bodyStartLine: 1 }
  }
  const close = lines.findIndex((l, i) => i > open && RE_CLOSE.test(l))
  // The engine reads an unclosed opener as frontmatter to the end of the file
  // (carve#5016), so the page would render empty.
  if (close === -1) {
    throw new SourceError(
      srcPath,
      open + 1,
      1,
      'frontmatter: the opening --- has no closing --- line, so the whole file would be metadata; close it, or write a thematic break as ***',
    )
  }

  if (bodyOpensFrontmatter(lines, close)) {
    throw new SourceError(
      srcPath,
      close + 2,
      1,
      'frontmatter: the line after the closing --- would open a second frontmatter block that hides the page; put a blank line between them',
    )
  }
  const format = (/^--- ?([A-Za-z0-9]*)/.exec(lines[open]!)?.[1] ?? '').toLowerCase()
  if (!READABLE_FRONTMATTER.has(format)) {
    throw new SourceError(
      srcPath,
      open + 1,
      1,
      `frontmatter: CarvePress reads YAML or JSON frontmatter, not ${format}; rewrite the block as ---yaml`,
    )
  }
  const raw = lines.slice(open + 1, close).map((line) => line.replace(/\r$/, '')).join('\n')
  let value: unknown
  try {
    const lineCounter = new LineCounter()
    const doc = parseDocument(raw, { lineCounter, prettyErrors: false })
    if (doc.errors.length > 0) {
      const error = doc.errors[0]!
      const pos = error.linePos?.[0] ?? lineCounter.linePos(error.pos[0])
      throw new SourceError(srcPath, pos.line + open + 1, pos.col, `frontmatter: ${error.message}`)
    }
    value = doc.toJS()
  } catch (error) {
    if (error instanceof SourceError) throw error
    const reason = error instanceof Error ? error.message : String(error)
    throw new SourceError(srcPath, open + 2, 1, `frontmatter: ${reason}`)
  }

  if (value === null) {
    return {
      data: {},
      body: lines.slice(close + 1).join('\n'),
      bodyStartLine: close + 2,
    }
  }
  if (
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new SourceError(srcPath, open + 2, 1, 'frontmatter: expected a YAML mapping')
  }

  return {
    data: value as Record<string, unknown>,
    body: lines.slice(close + 1).join('\n'),
    bodyStartLine: close + 2,
  }
}
