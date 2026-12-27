import { type Block, type BlockExtensionNode, type DocumentNode, type ExtensionRenderHost, type Node, type OutputAttribute, type OutputNode, type TableNode } from '@markup-carve/carve'
import { element } from '@markup-carve/carve/extensions'
import { declareExtension, type PressExtension } from './press-extension.js'

const NAME = 'carve-press.table-scroll'
const PANEL = `${NAME}-panel`

function captionId(nodes: readonly Node[]): string | undefined {
  for (const node of nodes) {
    if (node.attrs?.id !== undefined) return node.attrs.id
    const children = (node as { children?: Node[] }).children
    if (Array.isArray(children)) {
      const id = captionId(children)
      if (id !== undefined) return id
    }
  }
  return undefined
}

// The region is named after what the caption says now: a deletion is left out.
function captionText(nodes: readonly Node[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type === 'delete' || node.type === 'comment') continue
    const value = (node as { value?: unknown }).value
    if (typeof value === 'string' && (node.type === 'text' || node.type === 'code' || node.type === 'math')) out.push(value)
    else if (node.type === 'smart_punctuation') out.push(node.glyph)
    else if (node.type === 'soft_break' || node.type === 'hard_break') out.push(' ')
    else if (node.type === 'image') out.push((node as { alt?: string }).alt ?? '')
    const children = (node as { children?: Node[] }).children
    if (Array.isArray(children)) captionText(children, out)
  }
  return out
}

/** The fallback is the bare table: the engine refuses an extension in a fallback. */
function wrap(name: string, child: Block, table: Block): BlockExtensionNode {
  return { type: 'block_extension', name, version: '1', children: [child], fallback: [table] }
}

function wrapTables(blocks: Block[], inFigureGroup = false): { blocks: Block[]; wrapped: boolean } {
  let wrapped = false
  const out = blocks.map((block): Block => {
    if (block.type === 'table') {
      wrapped = true
      const scroller = wrap(NAME, block, block)
      return inFigureGroup ? wrap(PANEL, scroller, block) : scroller
    }
    const children = (block as { children?: unknown }).children
    if (!Array.isArray(children) || children.length === 0 || typeof (children[0] as Node | undefined)?.type !== 'string') return block
    const inner = wrapTables(children as Block[], block.type === 'figure_group')
    if (!inner.wrapped) return block
    wrapped = true
    return { ...block, children: inner.blocks } as Block
  })
  return { blocks: out, wrapped }
}

function render(node: BlockExtensionNode, host: ExtensionRenderHost): OutputNode {
  const table = node.children[0] as TableNode | undefined
  const attrs: OutputAttribute[] = [['class', 'table-scroll'], ['tabindex', '0']]
  if (table?.caption !== undefined) {
    attrs.push(['role', 'region'])
    const id = captionId(table.caption.children)
    if (id !== undefined) attrs.push(['aria-labelledby', id])
    else attrs.push(['aria-label', captionText(table.caption.children).join('').replace(/\s+/g, ' ').trim()])
  }
  return element('div', attrs, [host.blocks(node.children, host.blockDepth + 1)])
}

/** The engine writes a panel only around a table that is a direct child of the figure group (C2-H-064). */
function renderPanel(node: BlockExtensionNode, host: ExtensionRenderHost): OutputNode {
  return element('figure', [['class', 'carve-figure-panel']], [host.blocks(node.children, host.blockDepth + 1)])
}

/** Wraps every table in a keyboard-focusable scroll region; a captioned one is named after its caption. */
export function tableScrollExtension(): PressExtension {
  return {
    name: 'carve-press-table-scroll',
    extensions: [NAME, PANEL].map((name) => ({ name, version: '1', props: {}, slots: {} })),
    renderers: {
      [NAME]: { version: '1', render: (node, host) => render(node as BlockExtensionNode, host) },
      [PANEL]: { version: '1', render: (node, host) => renderPanel(node as BlockExtensionNode, host) },
    },
    transforms: [
      {
        name: NAME,
        transform(doc: DocumentNode): DocumentNode {
          const result = wrapTables(doc.children as Block[])
          return result.wrapped
            ? declareExtension(declareExtension({ ...doc, children: result.blocks }, NAME), PANEL)
            : doc
        },
      },
    ],
  }
}
