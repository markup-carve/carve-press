import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { validateCrossrefs, validateLinks, validateNav } from '../src/validate.js'
import type { Page } from '../src/content/discover.js'
import type { RenderedPage } from '../src/render/page.js'

const page = (relPath: string, html: string): RenderedPage =>
  ({ page: { relPath, route: '/x' }, html, outline: [], searchDoc: {} }) as unknown as RenderedPage

describe('validateLinks', () => {
  const routes = new Set(['/', '/start', '/guide/'])

  it('accepts links that resolve to a known route', () => {
    expect(() =>
      validateLinks([page('a.crv', '<a href="/start">s</a><a href="/guide/">g</a>')], routes, false),
    ).not.toThrow()
  })

  it('rejects a link to an unknown route and names the file', () => {
    expect(() => validateLinks([page('a.crv', '<a href="/nope">n</a>')], routes, false)).toThrow(
      /a\.crv.*\/nope/s,
    )
  })

  it('lists every dead link in one error', () => {
    try {
      validateLinks([page('a.crv', '<a href="/x1">1</a><a href="/x2">2</a>')], routes, false)
      expect.unreachable('should have thrown')
    } catch (error) {
      expect((error as Error).message + String((error as { details?: string[] }).details)).toContain(
        '/x1',
      )
      expect(String((error as { details?: string[] }).details)).toContain('/x2')
    }
  })

  it('ignores external, anchor, and mailto links', () => {
    const html =
      '<a href="https://x.com">e</a><a href="#frag">f</a><a href="mailto:a@b.c">m</a><a href="/start#f">s</a>'
    expect(() => validateLinks([page('a.crv', html)], routes, false)).not.toThrow()
  })

  it('is a no-op when ignoreDeadLinks is on', () => {
    expect(() => validateLinks([page('a.crv', '<a href="/nope">n</a>')], routes, true)).not.toThrow()
  })

  it('strips query strings before comparing links to routes', () => {
    expect(() => validateLinks([page('a.crv', '<a href="/start?from=a">s</a>')], routes, false)).not.toThrow()
  })

  const check = (href: string, known: string[], base = '/', site: Parameters<typeof validateLinks>[4] = {}) =>
    () => validateLinks([page('a.crv', `<a href="${href}">x</a>`)], new Set(known), false, base, site)

  it.each([
    ['/AT&amp;T', '/AT&T'],
    ['/caf%C3%A9', '/café'],
    ['/a&#39;b&#x27;c', "/a'b'c"],
    ['/guide/', '/guide'],
    ['/guide', '/guide/'],
    ['/100%', '/100%'],
  ])('accepts %s for the route %s', (href, route) => {
    expect(check(`/docs${href}`, [route], '/docs/')).not.toThrow()
  })

  it('wants a literal % escaped in a path it has to decode', () => {
    expect(check('/AT&amp;T-100%25', ['/AT&T-100%'])).not.toThrow()
    expect(check('/AT&amp;T-100%', ['/AT&T-100%'])).toThrow(/dead/)
    expect(check('/AT&amp;T%20Manual', ['/AT&T%20Manual'])).toThrow(/dead/)
    expect(check('/AT&amp;T%2520Manual', ['/AT&T%20Manual'])).not.toThrow()
  })

  it('reports a dead link the way the author wrote it', () => {
    expect(check('/docs/a&amp;b%20c', ['/x'], '/docs/')).toThrow(/a\.crv: \/a&b%20c/)
  })

  it('accepts public files and nothing beside them', () => {
    const site = { files: ['logo.svg', 'files/a b.pdf', 'demo/index.html', '100%.pdf'] }
    for (const href of ['/logo.svg', '/files/a%20b.pdf#page=2', '/demo/', '/demo', '/100%25.pdf']) expect(check(href, [], '/', site)).not.toThrow()
    for (const href of ['/logo.png', '/files/', '/files', '/100%.pdf']) expect(check(href, [], '/', site)).toThrow(/dead internal link/)
  })

  it('accepts routes and .html files when clean URLs are off', () => {
    const site = { cleanUrls: false }
    for (const href of ['/guide.html', '/guide', '/ref/']) expect(check(href, ['/guide', '/ref/'], '/', site)).not.toThrow()
    expect(check('/caf%C3%A9', ['/café'], '/', site)).toThrow(/dead/)
    for (const href of ['/guide/', '/ref']) expect(check(href, ['/guide', '/ref/'], '/', site)).toThrow(/dead/)
  })

  it('ignores protocol-relative links', () => {
    expect(() => validateLinks([page('a.crv', '<a href="//example.com/x">x</a>')], routes, false)).not.toThrow()
  })
})

describe('validateNav', () => {
  const routes = new Set(['/', '/start'])
  const theme = (over: object) =>
    ({ nav: [], sidebar: {}, socialLinks: [], outline: { level: [2, 3] }, ...over }) as never

  it('accepts nav and sidebar entries pointing at real routes', () => {
    expect(() =>
      validateNav(
        theme({
          nav: [{ text: 'S', link: '/start' }],
          sidebar: { '/': [{ text: 'G', items: [{ text: 'S', link: '/start' }] }] },
        }),
        routes,
      ),
    ).not.toThrow()
  })

  it('takes protocol-relative entries as external', () => {
    expect(() => validateNav(theme({ nav: [{ text: 'X', link: '//example.org/x' }] }), routes)).not.toThrow()
  })

  it('rejects a nav entry pointing nowhere', () => {
    expect(() => validateNav(theme({ nav: [{ text: 'X', link: '/gone' }] }), routes)).toThrow(
      /nav.*\/gone/s,
    )
  })

  it('rejects a sidebar entry pointing nowhere', () => {
    expect(() =>
      validateNav(
        theme({ sidebar: { '/': [{ text: 'G', items: [{ text: 'X', link: '/gone' }] }] } }),
        routes,
      ),
    ).toThrow(/sidebar.*\/gone/s)
  })

  it('checks nested nav dropdown items', () => {
    expect(() =>
      validateNav(theme({ nav: [{ text: 'G', items: [{ text: 'X', link: '/gone' }] }] }), routes),
    ).toThrow(/\/gone/)
  })

  it('rejects a duplicate sidebar link in the same sidebar', () => {
    expect(() =>
      validateNav(
        theme({
          sidebar: {
            '/': [
              {
                text: 'G',
                items: [
                  { text: 'S1', link: '/start' },
                  { text: 'S2', link: '/start' },
                ],
              },
            ],
          },
        }),
        routes,
      ),
    ).toThrow(/duplicate.*\/start/s)
  })

  it('warns, but does not fail, when a sidebar key does not end in slash', () => {
    // A non-slash key is legal and may be deliberate, so it must not block a
    // build - unlike a dead entry or a duplicate link, which cannot be right.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() =>
      validateNav(
        theme({ sidebar: { '/case': [{ text: 'G', items: [{ text: 'S', link: '/start' }] }] } }),
        routes,
      ),
    ).not.toThrow()
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\/case.*end in \//))
    warn.mockRestore()
  })
})

describe('validateCrossrefs', () => {
  const src = (source: string) =>
    ({ relPath: 'a.crv', source, bodyStartLine: 1 }) as unknown as Page

  it('accepts a crossref that resolves to a heading', () => {
    expect(() => validateCrossrefs([src('# Install\n\nSee </#Install>.\n')])).not.toThrow()
  })

  it('rejects a crossref with no matching heading', () => {
    // lintCarve reports this as broken-crossref: the reference renders as
    // literal text, which is exactly the silent degradation to fail on.
    expect(() => validateCrossrefs([src('# Install\n\nSee </#missing>.\n')])).toThrow(
      /broken-crossref/,
    )
  })

  // Engine 0.1.10 made every name lookup case-exact (carve-js#2520). A
  // cross-reference that differs from its heading id only in case used to
  // resolve, so a docs build that relied on it now fails here rather than
  // shipping literal text.
  it('rejects a crossref that differs from the heading id only in case', () => {
    expect(() => validateCrossrefs([src('# Install\n\nSee </#install>.\n')])).toThrow(
      /broken-crossref/,
    )
  })

  // Engine 0.1.10 extended unresolved-reference-link to reference IMAGES
  // (carve-js#2533). Both the labeled and the collapsed form render as literal
  // text, which is the degradation this validator exists to fail on.
  it('rejects a reference image with no matching definition', () => {
    expect(() => validateCrossrefs([src('![alt][Label]\n')])).toThrow(
      /unresolved-reference-link/,
    )
    expect(() => validateCrossrefs([src('![alt][]\n')])).toThrow(/unresolved-reference-link/)
  })

  // Engine 0.1.13 rules: each would ship a construct that reads differently
  // from what the author wrote, so each fails the build.
  it('rejects consumed-key-near-miss', () => {
    expect(() => validateCrossrefs([src('{tabel}\n```csv\na,b\n```\n')])).toThrow(/consumed-key-near-miss/)
  })

  // 0.2 folds both 0.1 continuation-marker rules into deprecated-continuation-marker,
  // which still fails the build because the marker renders as text.
  it.each([
    ['- +\n\npara\n', 'a.crv:1:3'],
    ['- a\n+\n\nb\n', 'a.crv:2:1'],
  ])('rejects a removed continuation marker in %j', (source, at) => {
    expect(() => validateCrossrefs([src(source)])).toThrow(new RegExp(`${at} deprecated-continuation-marker`))
  })

  // Carve 0.2.3 turned eight style rules off by default; carve.lint.rules turns them back on.
  it('fails on a style rule only when the site turns it on', () => {
    const overindented = ':: t\n: d\n\n    > b\n'
    expect(() => validateCrossrefs([src(overindented)])).not.toThrow()
    expect(() => validateCrossrefs([src(overindented)], undefined, { rules: { 'block-opener-overindented': 'on' } })).toThrow(
      /a\.crv:4:5 block-opener-overindented/,
    )
  })

  it('fails on a pasted Markdown separator row unless the site turns the rule off', () => {
    const pasted = '= T\n\n| a | b |\n|---|---|\n| 1 | 2 |\n'
    expect(() => validateCrossrefs([src(pasted)])).toThrow(/a\.crv:4:1 markdown-table-separator-row/)
    expect(() =>
      validateCrossrefs([src(pasted)], undefined, { rules: { 'markdown-table-separator-row': 'off' } }),
    ).not.toThrow()
  })

  it('fails on a hint-severity rule the site turns on', () => {
    const mixed = '# A\n\n= B\n'
    expect(() => validateCrossrefs([src(mixed)])).not.toThrow()
    expect(() => validateCrossrefs([src(mixed)], undefined, { rules: { 'heading-marker-mixed': 'on' } })).toThrow(
      /heading-marker-mixed/,
    )
  })

  it('runs platform rules only with their platform', () => {
    const mention = 'See #123 and @alex.\n'
    expect(() => validateCrossrefs([src(mention)])).not.toThrow()
    expect(() => validateCrossrefs([src(mention)], undefined, { platforms: ['github'] })).toThrow(/platform-mention-token/)
  })

  it('lets the site turn a default rule off', () => {
    const broken = '# Install\n\nSee </#missing>.\n'
    expect(() => validateCrossrefs([src(broken)], undefined, { rules: { 'broken-crossref': 'off' } })).not.toThrow()
  })

  it('lints included files at their own coordinates', async () => {
    const dir = await mkdtemp(resolve(tmpdir(), 'cp-lint-include-'))
    await writeFile(resolve(dir, 'part.crv'), 'Intro.\n\n{tabel}\n```csv\na,b\n```\n')
    const page = {
      relPath: 'index.crv',
      srcPath: resolve(dir, 'index.crv'),
      source: '# T\n\n{{ part.crv }}\n',
      bodyStartLine: 1,
    } as unknown as Page
    expect(() => validateCrossrefs([page])).not.toThrow()
    expect(() => validateCrossrefs([page], dir)).toThrow(
      /part\.crv:4:1 consumed-key-near-miss .*\(included from index\.crv\)/,
    )
  })

  it('reports the location in the original file, not the body', () => {
    const page = {
      relPath: 'a.crv',
      source: '\nSee </#missing>.\n',
      bodyStartLine: 4,
    } as unknown as Page
    // Body line 2 with a bodyStartLine of 4 is original line 5.
    expect(() => validateCrossrefs([page])).toThrow(/a\.crv:5:/)
  })
})
