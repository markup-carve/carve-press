import { describe, it, expect, vi } from 'vitest'
import { renderWithStack } from '../src/render/press-extension.js'
import type { LanguageRegistration } from '@shikijs/types'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveConfig } from '../src/config.js'
import { buildExtensionStack } from '../src/render/extensions.js'
import {
  clearHighlighterCache,
  createShikiExtension,
  createShikiHighlighter,
  highlighterCacheSizeForTest,
} from '../src/render/shiki.js'

const customGrammar = {
  name: 'custom',
  scopeName: 'source.custom',
  patterns: [{ name: 'keyword.custom', match: '\\bCUSTOM\\b' }],
} satisfies LanguageRegistration

const ext = await createShikiExtension({
  langs: ['bash', 'html', 'js', 'jsx', 'lisp', 'php', 'vb'],
  themes: { light: 'github-light', dark: 'github-dark' },
})

describe('createShikiExtension', () => {
  it('highlights a carve fence with the bundled TextMate grammar', async () => {
    const carveExt = await createShikiExtension({
      langs: ['carve'],
      themes: { light: 'github-light', dark: 'github-dark' },
    })
    const html = renderWithStack('```carve\n# Heading\n```\n', [carveExt])
    expect(html).toContain('shiki')
    expect(html).toContain('<span')
    expect(html).not.toMatch(/^<pre><code class="language-carve">/)
  })

  it('uses the shared Carve marker colors in both themes', async () => {
    const carveExt = await createShikiExtension({
      langs: ['carve'],
      themes: { light: 'github-light', dark: 'github-dark' },
    })
    const html = renderWithStack('```carve\n:: term\n: description\n- [x] done\n```\n', [carveExt])
    expect(html).toMatch(/color:#735c0f/i)
    expect(html).toMatch(/--shiki-dark:#f2cc60/i)
  })

  it('uses the shared caption colors in both themes', async () => {
    const carveExt = await createShikiExtension({
      langs: ['carve'],
      themes: { light: 'github-light', dark: 'github-dark' },
    })
    const html = renderWithStack('````carve\n```js\nx\n```\n^ Listing #: x\n````\n', [carveExt])
    expect(html).toMatch(/color:#bc4c00;font-weight:bold;--shiki-dark:#ffab70;[^"]*">\^</i)
    expect(html).toMatch(/color:#57606a;font-style:italic;--shiki-dark:#8b949e;[^"]*"> Listing/i)
  })

  it('leaves a notation comment out of the copied code when the scope pass is cut short before it', async () => {
    const options = { langs: ['js'], themes: { light: 'github-light', dark: 'github-dark' } }
    const source = '```js\nconst a = "b"; // [!code ++]\n```\n'
    const copied = (html: string) => /<template[^>]*>([^<]*)</.exec(html)![1]
    const extension = await createShikiExtension(options)
    const whole = copied(renderWithStack(source, [extension]))
    expect(whole).not.toContain('[!code')
    // Cut at each of the first looks at the clock, which the scope pass takes.
    for (let look = 2; look <= 20; look += 1) {
      let looks = 0
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => ((looks += 1) < look ? 0 : 20_000))
      try {
        expect(copied(renderWithStack(source, [extension]))).toBe(whole)
      } finally {
        clock.mockRestore()
      }
    }
  })

  it('honors a language added through config', async () => {
    const config = resolveConfig({
      title: 'Carve',
      shiki: { langs: ['c'] },
    })
    const extensions = await buildExtensionStack(config, config.shiki)
    const html = renderWithStack('```c\nint main(void) { return 0; }\n```\n', extensions)
    expect(html).toContain('shiki')
    expect(html).toContain('<span')
    expect(html).toContain('int')
  })

  it('highlights a fence in a language supplied as a registration object without warning', async () => {
    const customExt = await createShikiExtension({
      langs: [customGrammar],
      themes: { light: 'github-light', dark: 'github-dark' },
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const html = renderWithStack('```custom\nCUSTOM token\n```\n', [customExt])

      expect(html).toContain('shiki')
      expect(html).toContain('<span')
      expect(html).toContain('CUSTOM')
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('highlights a fence in a registered language', () => {
    const html = renderWithStack('```js\nconst x = 1\n```\n', [ext])
    expect(html).toContain('shiki')
    expect(html).toContain('const')
    expect(html).toContain('<span')
    expect(html).toContain('class="code-block"')
    expect(html).toContain('class="code-block__copy"')
    expect(html).toContain('<template data-code-block-copy>const x = 1</template>')
  })

  it('emits both theme variants as CSS variables', () => {
    const html = renderWithStack('```js\nconst x = 1\n```\n', [ext])
    expect(html).toContain('--shiki-dark')
  })

  it('renders an unregistered language plain and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const html = renderWithStack('```brainfuck\n+++\n```\n', [ext])
    expect(html).toContain('+++')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('brainfuck'))
    warn.mockRestore()
  })

  it('renders a fence with no language plain', () => {
    const html = renderWithStack('```\nplain\n```\n', [ext])
    expect(html).toContain('plain')
  })

  it('presents a {.diff} language fence while keeping the highlighting', () => {
    const html = renderWithStack('{.diff}\n```js\n  keep();\n- old();\n+ fresh();\n```\n', [ext])
    expect(html).toContain('has-diff')
    expect(html).toContain('class="line diff remove"')
    expect(html).toContain('class="line diff add"')
    expect(html).toContain('class="diff-marker">-</span>')
    expect(html).toContain('class="diff-marker">+</span>')
    // The marker is removed before tokenization: the removed line reads `old()`,
    // not `- old()`, and the language still tokenizes it (Shiki color spans).
    expect(html).toMatch(/class="diff-marker">-<\/span>[\s\S]*?old/)
    expect(html).toContain('<span style=')
  })

  it('presents a captioned {.diff} fence, whose class sits on the figure', () => {
    const html = renderWithStack('{#lst-a .diff}\n```js\n- old();\n+ fresh();\n```\n^ Listing #: x\n', [ext])
    expect(html).toContain('<figure id="lst-a" class="diff">')
    expect(html).toContain('has-diff')
    expect(html).toContain('class="line diff remove"')
    expect(html).toContain('class="line diff add"')
  })

  it('presents a {.diff} panel fence inside a figure group', () => {
    const html = renderWithStack('::: figure\n{.diff}\n```js\n- old();\n```\n^ a\n:::\n^ group\n', [ext])
    expect(html).toContain('has-diff')
    expect(html).toContain('class="line diff remove"')
  })

  it('needs diff as a whole class token on the figure or the fence', () => {
    for (const source of [
      '{.diffs}\n```js\n- old();\n```\n^ x\n',
      '{.side-diff}\n```js\n- old();\n```\n^ x\n',
      '{.side-diff}\n```js\n- old();\n```\n',
    ]) {
      const html = renderWithStack(source, [ext])
      expect(html).not.toContain('has-diff')
      expect(html).not.toContain('diff-marker')
    }
  })

  it('reads line-number and hl directives from a captioned fence figure', () => {
    const html = renderWithStack('{.line-numbers start="5" hl="2"}\n```js\none\ntwo\n```\n^ x\n', [ext])
    expect(html).toContain('code-block--line-numbers')
    expect(html).toContain('--code-block-line-start: 4')
    expect(html).toContain('class="line highlighted"')
  })

  it('keeps a captioned fence\'s directives off an identical uncaptioned fence before it', () => {
    const html = renderWithStack('{.foo}\n```js\none\n```\n\n{.foo .line-numbers start="5"}\n```js\none\n```\n^ x\n', [ext])
    const [first, second] = html.split('<figure')
    expect(first).not.toContain('code-block--line-numbers')
    expect(second).toContain('code-block--line-numbers')
    expect(second).toContain('--code-block-line-start: 4')
  })

  it('leaves an ordinary language fence without the diff presentation', () => {
    const html = renderWithStack('```js\n- old();\n```\n', [ext])
    expect(html).not.toContain('has-diff')
    expect(html).not.toContain('diff-marker')
  })

  it('escapes HTML in an unhighlighted block', () => {
    const html = renderWithStack('```\n<script>x</script>\n```\n', [ext])
    expect(html).not.toContain('<script>x')
    expect(html).toContain('&lt;script&gt;')
  })

  it('escapes HTML in a highlighted, registered-language block', () => {
    const html = renderWithStack('```js\n<script>alert(1)</script>\n```\n', [ext])
    expect(html).not.toContain('<script>alert(1)</script>')
  })

  it('preserves fence attributes and title on the highlighted path, alongside Shiki\'s own class/style/tabindex', () => {
    const html = renderWithStack(
      '{#my-id .foo data-x=y}\n```js "src/index.js"\nconst x = 1\n```\n', [ext])
    const openTag = /<pre[^>]*>/.exec(html)?.[0] ?? ''
    expect(openTag).toContain('id="my-id"')
    expect(openTag).not.toContain('title="src/index.js"')
    expect(openTag).toContain('data-x="y"')
    expect(html).toContain('<div class="code-block__title">src/index.js</div>')
    // Shiki's own markers must survive, merged into the same class attribute
    // as the author's class, not replaced by it.
    expect((openTag.match(/class="/g) ?? []).length).toBe(1)
    expect(openTag).toContain('shiki-themes')
    expect(openTag).toContain('foo')
    expect(openTag).toMatch(/style="[^"]*"/)
    expect(openTag).toContain('tabindex="0"')
  })

  it('consumes the render directives instead of emitting them on the pre', () => {
    const html = renderWithStack(
      '{hl="1,3" .line-numbers start="5"}\n```js\nconst a = 1\nconst b = 2\nconst c = 3\n```\n', [ext])
    const openTag = /<pre[^>]*>/.exec(html)?.[0] ?? ''
    expect(openTag).not.toContain('hl=')
    expect(openTag).not.toContain('start=')
    expect(openTag).not.toContain('line-numbers')
    // The wrapper is where those directives actually take effect.
    expect(html).toContain('code-block--line-numbers')
    expect(html).toContain('--code-block-line-start: 4')
    expect((html.match(/class="line highlighted"/g) ?? []).length).toBe(2)
  })

  it('renders the copy control as a labeled icon rather than a text button', () => {
    const html = renderWithStack('```js\nconst a = 1\n```\n', [ext])
    const button = /<button class="code-block__copy".*?<\/button>/s.exec(html)?.[0] ?? ''

    expect(button).toContain('aria-label="Copy code"')
    expect(button).toContain('class="code-block__copy-icon"')
    expect(button).toContain('class="code-block__copy-check"')
    expect(button).toContain('<svg')
    // No text node: a word here sits on top of the first line of code, which is
    // why the control is an icon that appears on hover.
    expect(button.replace(/<[^>]*>/g, '').trim()).toBe('')
  })

  it('copies code without the notation comments the renderer consumed', () => {
    const html = renderWithStack(
      '```js\nconst a = 1 // [!code ++]\nconst b = 2 // [!code highlight]\n```\n', [ext])
    const copyText = /<template data-code-block-copy>(.*?)<\/template>/s.exec(html)?.[1] ?? ''
    expect(copyText).toBe('const a = 1\nconst b = 2')
    expect(html).toContain('line diff add')
  })

  const copied = (source: string): string =>
    /<template data-code-block-copy>(.*?)<\/template>/s.exec(renderWithStack(source, [ext]))?.[1] ?? ''

  it('copies notation-looking text inside a string', () => {
    expect(copied('```js\nconst s = "// [!code ++]";\n```\n')).toBe('const s = "// [!code ++]";')
  })

  it('copies trailing spaces inside a template literal', () => {
    expect(copied('```js\nconst s = `a   \nb`\n```\n')).toBe('const s = `a   \nb`')
  })

  it('copies the rest of a comment that also held a notation', () => {
    expect(copied('```js\nlet a // keep [!code highlight]\n  let b\n```\n')).toBe('let a // keep\n  let b')
  })

  it.each([
    ['a string at the end of a line', 'js', 'const s = "[!code ++]"', 'const s = "[!code ++]"'],
    ['a string alone on a line', 'js', "'[!code ++]'", "'[!code ++]'"],
    ['the space before an inline comment', 'js', 'const /* [!code highlight] */x = 1', 'const x = 1'],
    ['a highlighted word', 'js', 'let foo = foo // [!code word:foo]', 'let foo = foo'],
    ['a highlighted word after a comment character', 'php', '#foo // [!code word:foo]', '#foo'],
    ['a string beside a notation', 'js', 'const s = "[!code ++]"; // [!code highlight]', 'const s = "[!code ++]";'],
    ['a comment kept beside a highlighted word', 'js', 'let foo = 1 // [!code word:foo]\nfoo++ // keep foo [!code highlight]', 'let foo = 1\nfoo++ // keep foo'],
    ['a string that goes on in the next line', 'bash', 'echo "[!code ++]\nfoo"', 'echo "[!code ++]\nfoo"'],
    ['a comment that starts with a quote', 'vb', "Dim a ' [!code ++]", 'Dim a'],
    ['a string in a language with quote comments', 'vb', 'Dim s = "[!code ++]"', 'Dim s = "[!code ++]"'],
    ['a notation inside a template literal', 'js', 'const s = `\n// show [!code focus]\n`', 'const s = `\n// show [!code focus]\n`'],
    ['the end of a comment as written', 'js', 'let n = 0.5 // 50% [!code highlight]', 'let n = 0.5 // 50%'],
    ['a block comment that also held a notation', 'js', 'let n /* C# [!code highlight] */ = 1', 'let n /* C#*/ = 1'],
    ['the text after a notation', 'bash', 'echo hi # [!code highlight] note', 'echo hi # note'],
    ['an indented comment with text after a notation', 'js', '  // [!code highlight] note', '  // note'],
    ['quoted text of a page', 'html', '<p>\n"[!code ++]"\n</p>', '<p>\n"[!code ++]"\n</p>'],
    ['a comment after an escaped word notation', 'js', 'const x = arr[0] // lookup [!code word:arr[0\\]]', 'const x = arr[0] // lookup'],
    ['a second notation of the same kind', 'js', 'let x // text [!code ++] [!code ++]', 'let x // text [!code ++]'],
    ['a notation the page keeps after another one', 'js', 'let x // [!code ++] [!code --]', 'let x // [!code --]'],
    ['a quoted word at the end of a comment', 'js', 'let x // say "hi" [!code ++]', 'let x // say "hi"'],
    ['a mark after a notation', 'js', 'let x // [!code highlight] 50%', 'let x // 50%'],
    ['a word notation that ends in a backslash', 'js', "const s = '\\\\' // text [!code word:\\]", "const s = '\\\\' // text"],
    ['a mark before a notation the page keeps', 'js', 'let x // 50% [!code ++] [!code ++]', 'let x // 50% [!code ++]'],
    ['a mark before a word notation', 'js', 'const x = arr[0] // 50% [!code word:arr[0\\]]', 'const x = arr[0] // 50%'],
    ['a comment without the opener at its end', 'lisp', ';; text ;; [!code highlight]', ';; text'],
    ['slashes at the end of a comment', 'js', 'let x // https:// [!code ++]', 'let x // https://'],
    ['an unknown notation', 'js', 'let a // [!code nope]', 'let a // [!code nope]'],
    ['JSX without a spaced comment', 'jsx', 'const a = <p>{ /* [!code highlight] */ }</p>', 'const a = <p></p>'],
    ['JSX without its comment', 'jsx', 'const a = <p>{/* [!code highlight] */}</p>', 'const a = <p></p>'],
  ])('copies %s', (_label, lang, code, expected) => {
    expect(copied('```' + lang + '\n' + code + '\n```\n')).toBe(expected.replaceAll('<', '&lt;').replaceAll('>', '&gt;'))
  })

  it.each(['+', '-'])('copies a language diff of a lone %s once', (marker) => {
    expect(copied('{.diff}\n```js\n' + marker + '\n```\n')).toBe(marker)
  })

  it('copies a language diff with its markers', () => {
    expect(copied('{.diff}\n```js\n+let a // [!code focus]\n-let b\n let c\n```\n')).toBe('+let a\n-let b\n let c')
  })

  it('copies a plain fence verbatim, notation-looking text included', () => {
    const html = renderWithStack('```text\nconst a = 1 // [!code ++]\n```\n', [ext])
    const copyText = /<template data-code-block-copy>(.*?)<\/template>/s.exec(html)?.[1] ?? ''
    // Nothing consumed the marker here, so it is content, not an instruction.
    expect(copyText).toBe('const a = 1 // [!code ++]')
  })

  it('preserves fence attributes and title for an unregistered language', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const html = renderWithStack(
      '{#my-id .foo data-x=y}\n```brainfuck "src/prog.b"\n+++\n```\n', [ext])
    expect(html).toContain('id="my-id"')
    expect(html).toContain('class="foo"')
    expect(html).toContain('data-x="y"')
    expect(html).not.toContain('title="src/prog.b"')
    expect(html).toContain('<div class="code-block__title">src/prog.b</div>')
    warn.mockRestore()
  })

  it('preserves fence attributes for a fence with no language', () => {
    const html = renderWithStack('{#my-id .foo data-x=y}\n```\nplain\n```\n', [ext])
    expect(html).toContain('id="my-id"')
    expect(html).toContain('class="foo"')
    expect(html).toContain('data-x="y"')
  })

  it('applies Shiki notation transformer classes', () => {
    const html = renderWithStack(
      ['```js', 'const add = 1 // [!code ++]', 'const remove = 2 // [!code --]', 'const hot = 3 // [!code highlight]', '```'].join(
        '\n',
      ), [ext])
    expect(html).toContain('diff')
    expect(html).toContain('add')
    expect(html).toContain('remove')
    expect(html).toContain('highlighted')
    expect(html.match(/<pre[\s\S]*<\/pre>/)?.[0] ?? '').not.toContain('[!code ++]')
  })

  it('highlights 1-based line ranges from fence attributes', () => {
    const html = renderWithStack('{hl="1,3-4"}\n```js\none\ntwo\nthree\nfour\n```\n', [ext])
    const highlighted = html.match(/class="line highlighted"/g) ?? []
    expect(highlighted).toHaveLength(3)
  })

  it('warns once per malformed highlight range value', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    renderWithStack('{hl="x"}\n```js\none\n```\n\n{hl="x"}\n```js\ntwo\n```\n', [ext])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('hl="x"'))
    warn.mockRestore()
  })

  it('renders line numbers through CSS counters, not HTML text', async () => {
    const ext = await createShikiExtension({
      langs: ['js'],
      themes: { light: 'github-light', dark: 'github-dark' },
      lineNumbers: 5,
    })
    const html = renderWithStack('```js\none\ntwo\n```\n', [ext])
    expect(html).toContain('code-block--line-numbers')
    expect(html).toContain('--code-block-line-start: 4')
    expect(html).not.toContain('>5<')
    expect(html).not.toContain('>6<')
    const css = readFileSync(resolve(import.meta.dirname, '../theme/default.css'), 'utf8')
    expect(css).toContain('.code-block--line-numbers .line::before')
    expect(css).toContain('content: counter(code-line)')
  })

  it('lets per-fence line number classes beat config', async () => {
    const ext = await createShikiExtension({
      langs: ['js'],
      themes: { light: 'github-light', dark: 'github-dark' },
      lineNumbers: true,
    })
    expect(renderWithStack('{.no-line-numbers}\n```js\none\n```\n', [ext])).not.toContain(
      'code-block--line-numbers',
    )
    expect(renderWithStack('{.line-numbers start="9"}\n```js\none\n```\n', [ext])).toContain(
      '--code-block-line-start: 8',
    )
  })
})

describe('plain-text fence languages', () => {
  it('renders a txt fence plain without warning', async () => {
    // `txt` means "no highlighting", so warning about it asks the author to fix
    // something that is already correct. Shiki never lists these as loaded.
    const ext = await createShikiExtension({
      langs: ['js'],
      themes: { light: 'github-light', dark: 'github-dark' },
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const html = renderWithStack('```txt\nhello\n```\n', [ext])
    expect(html).toContain('hello')
    expect(html).not.toContain('shiki')
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('still warns for a genuinely unregistered language', async () => {
    const ext = await createShikiExtension({
      langs: ['js'],
      themes: { light: 'github-light', dark: 'github-dark' },
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    renderWithStack('```brainfuck\n+++\n```\n', [ext])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('brainfuck'))
    warn.mockRestore()
  })
})

describe('code-group highlighting', () => {
  it('highlights a registered-language fence inside a code group', async () => {
    const config = resolveConfig({
      title: 'Carve',
      shiki: { langs: ['js'] },
    })
    const extensions = await buildExtensionStack(config, config.shiki)
    const html = renderWithStack('::: code-group\n```js\nconst x = 1\n```\n:::\n', extensions)
    const panel = html.match(/<div class="code-group-panel"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? ''
    expect(panel).toContain('shiki')
    expect(panel).toContain('<span')
    expect(panel).not.toContain('<pre><code class="language-js">')
  })

  it('renders an unregistered language inside a code group plain and warns', async () => {
    const config = resolveConfig({
      title: 'Carve',
      shiki: { langs: ['js'] },
    })
    const extensions = await buildExtensionStack(config, config.shiki)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const html = renderWithStack('::: code-group\n```brainfuck\n+++\n```\n:::\n', extensions)
    const panel = html.match(/<div class="code-group-panel"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? ''
    expect(panel).toContain('+++')
    expect(panel).toContain('<pre><code class="language-brainfuck">')
    expect(panel).not.toContain('shiki')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('brainfuck'))
    warn.mockRestore()
  })
})

describe('Shiki highlighter cache', () => {
  it('shares cached highlighters for equivalent languages and separates different registrations', async () => {
    clearHighlighterCache()
    const equivalentGrammar = {
      patterns: [{ match: '\\bCUSTOM\\b', name: 'keyword.custom' }],
      scopeName: 'source.custom',
      name: 'custom',
    } satisfies LanguageRegistration
    const differentGrammar = {
      ...customGrammar,
      patterns: [{ name: 'string.custom', match: '\\bCUSTOM\\b' }],
    } satisfies LanguageRegistration
    const themes = { light: 'github-light', dark: 'github-dark' }

    try {
      await createShikiHighlighter({ langs: ['js', customGrammar], themes })
      await createShikiHighlighter({ langs: [equivalentGrammar, 'js'], themes })
      expect(highlighterCacheSizeForTest()).toBe(1)

      await createShikiHighlighter({ langs: ['js', differentGrammar], themes })
      expect(highlighterCacheSizeForTest()).toBe(2)
    } finally {
      clearHighlighterCache()
    }
  })

  it('does not share unregistered-language warning state between highlight callbacks', async () => {
    clearHighlighterCache()
    const opts = {
      langs: ['js'],
      themes: { light: 'github-light', dark: 'github-dark' },
    }
    const first = await createShikiHighlighter(opts)
    const second = await createShikiHighlighter(opts)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      first('+++', 'brainfuck')
      first('+++', 'brainfuck')
      second('+++', 'brainfuck')

      expect(warn).toHaveBeenCalledTimes(2)
      expect(warn).toHaveBeenNthCalledWith(1, expect.stringContaining('brainfuck'))
      expect(warn).toHaveBeenNthCalledWith(2, expect.stringContaining('brainfuck'))
    } finally {
      warn.mockRestore()
      clearHighlighterCache()
    }
  })
})

// Carve 0.2 uses a marker-line `+` as an attachment candidate only when its
// list or quote host is valid. An indented `+` and invalid hosts stay text.
describe('pinned carve grammar', () => {
  it('scopes valid plus attachment candidates and leaves invalid hosts as text', async () => {
    const { createHighlighter } = await import('shiki')
    const grammar = JSON.parse(
      readFileSync(
        resolve(import.meta.dirname, '../node_modules/@markup-carve/carve-grammars/textmate/carve.tmLanguage.json'),
        'utf8',
      ),
    ) as LanguageRegistration
    const highlighter = await createHighlighter({ langs: [grammar], themes: ['github-light'] })
    const plusScopes = (source: string) =>
      highlighter
        .codeToTokens(source, { lang: grammar.name, theme: 'github-light', includeExplanation: true })
        .tokens.flat()
        .flatMap((token) => token.explanation ?? [])
        .filter((part) => part.content.trim() === '+')
        .flatMap((part) => part.scopes.map((scope) => scope.scopeName))
    const marker = 'punctuation.definition.list.continuation.carve'

    expect(plusScopes('- +\n  > quote\n')).toContain(marker)
    expect(plusScopes('- item\n  +\n  > quote\n')).not.toContain(marker)
    expect(plusScopes('>no space\n+\n')).not.toContain(marker)
    expect(plusScopes('-\titem\n+\n')).not.toContain(marker)
    highlighter.dispose()
  })
})

describe('csv and tsv fences', () => {
  const colorOf = (html: string, text: string): string | undefined =>
    new RegExp(`<span style="color:(#[0-9A-Fa-f]{6})[^"]*">${text}</span>`).exec(html)?.[1]

  it('scopes the separator apart from the fields with the default languages', async () => {
    const config = resolveConfig({ title: 'Carve' })
    const extensions = await buildExtensionStack(config, config.shiki)
    const html = renderWithStack('```csv\nname,qty\napple,2\n```\n', extensions)
    const separator = colorOf(html, ',')
    const field = colorOf(html, 'apple')
    expect(separator).toBeDefined()
    expect(field).toBeDefined()
    expect(separator).not.toBe(field)
  })

  it('highlights a tsv fence', async () => {
    const tsvExt = await createShikiExtension({
      langs: ['tsv'],
      themes: { light: 'github-light', dark: 'github-dark' },
    })
    const html = renderWithStack('```tsv\nname\tqty\napple\t2\n```\n', [tsvExt])
    expect(colorOf(html, '\t')).not.toBe(colorOf(html, 'apple'))
  })

  it('resolves a csv fence embedded in a carve fence', async () => {
    const carveExt = await createShikiExtension({
      langs: ['carve'],
      themes: { light: 'github-light', dark: 'github-dark' },
    })
    const html = renderWithStack('````carve\n```csv\nname,qty\napple,2\n```\n````\n', [carveExt])
    expect(colorOf(html, ',')).toBeDefined()
    expect(colorOf(html, ',')).not.toBe(colorOf(html, 'apple'))
  })
})
