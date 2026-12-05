import { describe, it, expect } from 'vitest'
import { frontmatterExcerpt, proseExcerpt, regionExcerpt } from '../src/content/excerpt.js'

describe('frontmatterExcerpt', () => {
  it('prefers excerpt, then summary, then description', () => {
    expect(frontmatterExcerpt({ excerpt: 'E', summary: 'S', description: 'D' })).toBe('E')
    expect(frontmatterExcerpt({ summary: 'S', description: 'D' })).toBe('S')
    expect(frontmatterExcerpt({ description: 'D' })).toBe('D')
    expect(frontmatterExcerpt({ excerpt: '  ', title: 'T' })).toBeUndefined()
  })
})

describe('proseExcerpt', () => {
  it('skips a leading heading instead of returning it', () => {
    expect(proseExcerpt('# Release notes\n\nFaster tables.\n')).toBe('Faster tables.')
    expect(proseExcerpt('= Release notes\n\nFaster tables.\n')).toBe('Faster tables.')
  })

  it('reads Carve inline syntax from the tree', () => {
    expect(proseExcerpt('See [the guide](/guide/) for *strong* and /emphasis/ text.\n')).toBe(
      'See the guide for strong and emphasis text.',
    )
  })

  it('joins soft breaks with a space and keeps typographic glyphs', () => {
    expect(proseExcerpt("It's one\nparagraph.\n")).toBe('It’s one paragraph.')
  })

  it('skips comments and code blocks', () => {
    expect(proseExcerpt('%% internal note\n\n```js\nx()\n```\n\nThe text.\n')).toBe('The text.')
  })

  it('returns an empty string without a paragraph', () => {
    expect(proseExcerpt('# Only a heading\n')).toBe('')
  })
})

describe('regionExcerpt', () => {
  it('returns the plain text of the summary region', () => {
    const source = '# Post\n\n%% #region summary\nThe *teaser*.\n\nSecond part.\n%% #endregion\n\nBody.\n'
    expect(regionExcerpt(source)).toBe('The teaser. Second part.')
  })

  it('returns undefined without a summary region', () => {
    expect(regionExcerpt('Body.\n')).toBeUndefined()
    expect(regionExcerpt('%% #region other\nText.\n%% #endregion\n')).toBeUndefined()
  })
})
