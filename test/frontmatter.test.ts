import { describe, it, expect } from 'vitest'
import { parse, render } from '@markup-carve/carve'
import { splitFrontmatter } from '../src/content/frontmatter.js'
import { SourceError } from '../src/errors.js'

describe('splitFrontmatter', () => {
  it('splits a leading fence into data and body', () => {
    const src = '---\ntitle: Get Started\ndescription: Try it\n---\n\n# H\n'
    const r = splitFrontmatter(src)
    expect(r.data).toEqual({ title: 'Get Started', description: 'Try it' })
    expect(r.body).toBe('\n# H\n')
    expect(r.bodyStartLine).toBe(5)
  })

  it('returns empty data when there is no fence', () => {
    const r = splitFrontmatter('# H\n')
    expect(r.data).toEqual({})
    expect(r.body).toBe('# H\n')
    expect(r.bodyStartLine).toBe(1)
  })

  // carve#5016: the engine reads an unclosed first-line opener as frontmatter
  // to the end of the file, so the page would silently render empty.
  it.each([
    ['---\ntitle: X\n\ntext\n'],
    ['---\n\ntext\n'],
    ['--- yaml\ntitle: X\n'],
    ['---\n'],
    ['---'],
  ])('rejects an unclosed opener in %j', (src) => {
    let caught: unknown
    try {
      splitFrontmatter(src, 'docs/page.crv')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(SourceError)
    expect((caught as SourceError).line).toBe(1)
    expect((caught as SourceError).message).toMatch(/no closing ---/)
  })

  it('agrees with the engine that an unclosed opener is all metadata', () => {
    expect(render('---\ntitle: X\n\ntext\n')).toBe('')
  })

  // C2-B-233: attribute lines from line 1 above a typed opener open the document frontmatter.
  it.each([
    ['{#a}\n---yaml\ntitle: T\n---\n\n# H\n', 5],
    ['{#a .b k=v}\n--- yaml\ntitle: T\n---\n# H\n', 5],
    ['{#a}\n{.b}\n---json\n{"title": "T"}\n---\n\n# H\n', 6],
    ['{#a}\r\n---yaml\r\ntitle: T\r\n---\r\n\r\n# H\r\n', 5],
    ['  {#a}\n---yaml\ntitle: T\n---\n\n# H\n', 5],
    ['\uFEFF{#a}\n---yaml\ntitle: T\n---\n\n# H\n', 5],
    ['\uFEFF---\ntitle: T\n---\n\n# H\n', 4],
  ])('reads frontmatter under attribute lines in %j', (src, bodyStartLine) => {
    const r = splitFrontmatter(src)
    expect(r.data).toEqual({ title: 'T' })
    expect(r.bodyStartLine).toBe(bodyStartLine)
    expect(r.body.trim()).toBe('# H')
  })

  it('reads frontmatter under a long run of attribute lines', () => {
    expect(splitFrontmatter(`${'{.a}\n'.repeat(80)}---yaml\ntitle: T\n---\n# H\n`).data).toEqual({ title: 'T' })
  })

  it('leaves attribute lines above a bare opener or a heading alone', () => {
    for (const src of ['{#a}\n---\ntitle: T\n---\n', '{#a}\n# H\n', '{#a}\n---yaml\r']) {
      expect(splitFrontmatter(src)).toEqual({ data: {}, body: src, bodyStartLine: 1 })
    }
  })

  it('rejects an unclosed opener under attribute lines at the opener line', () => {
    expect(() => splitFrontmatter('{#a}\n---yaml\ntitle: T\n', 'p.crv')).toThrow(/no closing ---/)
    try {
      splitFrontmatter('{#a}\n---yaml\ntitle: T\n', 'p.crv')
    } catch (error) {
      expect((error as SourceError).line).toBe(2)
    }
  })

  it.each([
    ['---\ntitle: T\n---\n---\n\n# H\n', 4],
    ['  {#a}\n---yaml\ntitle: T\n---\n\uFEFF---\n\n# H\n', 5],
  ])('refuses a fence directly after the closer in %j', (src, line) => {
    expect(() => splitFrontmatter(src, 'p.crv')).toThrow(/second frontmatter block that hides the page/)
    try {
      splitFrontmatter(src, 'p.crv')
    } catch (error) {
      expect((error as SourceError).line).toBe(line)
    }
  })

  it.each(['---\ntitle: T\n---\n---  text\n\n# H\n', '---\ntitle: T\n---\n\n---toml\nx\n---\n# H\n', '---\ntitle: T\n---\n---\r'])(
    'keeps a body whose first line the engine reads alike in %j',
    (src) => {
      expect(splitFrontmatter(src).data).toEqual({ title: 'T' })
    },
  )

  it.each(['---toml\ntitle = "T"\n---\n', '{#a}\n---toml\ntitle = "T"\n---\n'])(
    'names the format it cannot read in %j',
    (src) => {
      expect(() => splitFrontmatter(src, 'p.crv')).toThrow(/reads YAML or JSON frontmatter, not toml/)
    },
  )

  it('leaves a later thematic break alone', () => {
    const r = splitFrontmatter('# H\n\n---\n\ntext\n')
    expect(r.data).toEqual({})
    expect(r.bodyStartLine).toBe(1)
  })

  it('reads a CRLF block without carriage returns in the values', () => {
    expect(splitFrontmatter('---\r\ntitle: T\r\n---\r\n').data).toEqual({ title: 'T' })
  })

  it('strips matching quotes from a value', () => {
    expect(splitFrontmatter('---\ntitle: "X: Y"\n---\n').data).toEqual({ title: 'X: Y' })
    expect(splitFrontmatter("---\ntitle: 'X'\n---\n").data).toEqual({ title: 'X' })
  })

  it('parses booleans and integers', () => {
    const r = splitFrontmatter('---\ndraft: true\norder: 3\nname: true story\n---\n')
    expect(r.data).toEqual({ draft: true, order: 3, name: 'true story' })
  })

  it('ignores blank lines and # comments inside the fence', () => {
    const r = splitFrontmatter('---\n# a comment\n\ntitle: X\n---\n')
    expect(r.data).toEqual({ title: 'X' })
  })

  it('parses a nested key as real YAML structure', () => {
    const r = splitFrontmatter('---\nnav:\n  - a\n---\nBody\n')
    expect(r.data).toEqual({ nav: ['a'] })
    expect(r.body).toBe('Body\n')
    expect(r.bodyStartLine).toBe(5)
  })

  it('reads an empty YAML value as null', () => {
    const r = splitFrontmatter('---\ntitle: X\nsubtitle:\nlayout: post\n---\n')
    expect(r.data).toEqual({ title: 'X', subtitle: null, layout: 'post' })
  })

  it('reads scalars correctly alongside a nested block', () => {
    const r = splitFrontmatter(
      '---\ntitle: Home\ndescription: Docs\nhero:\n  name: Carve\n  image:\n    src: /logo.svg\n---\n# Body\n',
    )
    expect(r.data.title).toBe('Home')
    expect(r.data.description).toBe('Docs')
    expect(r.data.hero).toEqual({ name: 'Carve', image: { src: '/logo.svg' } })
    expect(r.bodyStartLine).toBe(9)
  })

  it('keeps bodyStartLine correct for nested values', () => {
    const r = splitFrontmatter(
      '---\nlayout: home\nhero:\n  name: Carve\nfeatures:\n  - title: Visual Mnemonics\n    details: See <details>\n---\n# Body\n',
    )
    expect(r.bodyStartLine).toBe(9)
    expect(r.body).toBe('# Body\n')
    expect(r.data).toEqual({
      layout: 'home',
      hero: { name: 'Carve' },
      features: [{ title: 'Visual Mnemonics', details: 'See <details>' }],
    })
  })

  it('throws a SourceError on malformed YAML with source-file line offsets', () => {
    let caught: unknown
    try {
      splitFrontmatter('---\ntitle: X\nhero:\n  name: Carve\n bad\n---\n', 'docs/index.md')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(SourceError)
    expect((caught as SourceError).srcPath).toBe('docs/index.md')
    expect((caught as SourceError).line).toBe(5)
    expect((caught as SourceError).message).toMatch(/^frontmatter:/)
  })

  // C2-B-161 and C2-B-164: one ASCII word, glued or after one space, and nothing else.
  it.each(['---  yaml', '---\tyaml', '---x_y', '---x-y', '--- yaml json'])('leaves %j as text', (opener) => {
    const source = `${opener}\ntitle: Visible\n---\n\n# Page\n`
    expect(splitFrontmatter(source)).toEqual({ data: {}, body: source, bodyStartLine: 1 })
    expect(parse(source).children[0]?.type).not.toBe('frontmatter')
  })

  it.each(['---', '---  ', '---yaml', '--- YAML\t', '---json\r'])('reads %j as an opener', (opener) => {
    expect(splitFrontmatter(`${opener}\n{title: Kept}\n---\n`).data).toEqual({ title: 'Kept' })
  })

  it('throws on frontmatter that is not a YAML mapping', () => {
    expect(() => splitFrontmatter('---\n- nav\n---\n')).toThrow(/expected a YAML mapping/)
  })
})
