import { includeRegion, parse } from '@markup-carve/carve'

interface TextNode {
  type: string
  level?: number
  value?: string
  glyph?: string
  text?: string
  href?: string
  options?: { code?: boolean | string; shift?: number }
  children?: TextNode[]
}

const SKIPPED = new Set(['code_block', 'raw_block', 'comment', 'frontmatter', 'footnote_definition'])
const BREAKS = new Set(['soft_break', 'hard_break'])

function collect(node: TextNode, out: string[]): void {
  if (SKIPPED.has(node.type)) return
  if (BREAKS.has(node.type)) {
    out.push(' ')
    return
  }
  if (node.type === 'smart_punctuation') {
    out.push(node.glyph ?? '')
    return
  }
  if (node.type === 'text' || node.type === 'code') {
    out.push(node.value ?? '')
    return
  }
  if (node.type === 'autolink') {
    out.push(node.text ?? node.href ?? '')
    return
  }
  for (const child of node.children ?? []) collect(child, out)
}

function plain(nodes: TextNode[]): string {
  return nodes
    .map((node) => {
      const out: string[] = []
      collect(node, out)
      return out.join('')
    })
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The top-level blocks of a page, for the functions below that read the same page. */
export function blocks(source: string): TextNode[] {
  return (parse(source) as unknown as TextNode).children ?? []
}

function firstParagraph(nodes: TextNode[]): TextNode | undefined {
  for (const node of nodes) {
    if (SKIPPED.has(node.type) || node.type === 'heading') continue
    if (node.type === 'paragraph') {
      if (plain([node]) !== '') return node
      continue
    }
    const found = firstParagraph(node.children ?? [])
    if (found !== undefined) return found
  }
  return undefined
}

/** The teaser an author set in frontmatter: `excerpt`, its alias `summary`, then `description`. */
export function frontmatterExcerpt(frontmatter: Record<string, unknown>): string | undefined {
  for (const key of ['excerpt', 'summary', 'description']) {
    const value = frontmatter[key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return undefined
}

/** The plain text of the `summary` region (`%% #region summary` to `%% #endregion`), which also stays in the page. */
export function regionExcerpt(source: string): string | undefined {
  if (!source.includes('#region summary')) return undefined
  const region = includeRegion(source, 'summary')
  if (!region.ok) return undefined
  const text = plain(blocks(region.text))
  return text === '' ? undefined : text
}

/** The plain text of the first paragraph of the parsed page; headings, code and comments are skipped. */
export function proseExcerpt(source: string, nodes = blocks(source)): string {
  const paragraph = firstParagraph(nodes)
  return paragraph === undefined ? '' : plain([paragraph])
}

/**
 * The plain text of the first H1, which titles a page without a frontmatter
 * title. Empty when an include that can hold an H1 comes first.
 */
export function headingTitle(nodes: TextNode[]): string | undefined {
  for (const node of nodes) {
    if (node.type === 'include') {
      if (node.options?.code || (node.options?.shift ?? 0) > 0) continue
      return ''
    }
    const title = node.type === 'heading' && node.level === 1 ? plain([node]) : headingTitle(node.children ?? [])
    if (title !== undefined) return title
  }
  return undefined
}
