import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildSite } from '../src/build.js'
import type { UserConfig } from '../src/config.js'
import { headerNavHtml, sidebarHtml } from '../src/layout/doc.js'
import { PersistentRenderCache } from '../src/render-cache.js'
import { filesAtRoutes, leadsToFile, publicLink, publicPath } from '../src/content/route.js'
import { llmsTxt } from '../src/extensions/llms-txt.js'
import { sitemap } from '../src/extensions/sitemap.js'
import { mapStaticRequest } from '../src/server.js'

async function site(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), 'cp-urls-'))
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true })
    await writeFile(resolve(root, path), text)
  }
  return root
}

const PAGES = {
  'docs/index.crv': '---\ntitle: Home\nlayout: home\nhero:\n  name: H\n  actions:\n    - text: Go\n      link: /guide#start\n---\n',
  'docs/guide.crv': '# Guide\n\n[v](/v1.2?a=b#c) [r](/ref/) [c](/caf%C3%A9) [based](/docs/v1.2) [logo](/logo.svg) [x](https://example.org/guide)\n',
  'docs/v1.2.crv': '# Version\n\n{href="/guide"}\n[see][g]\n\n[g]: /guide\n',
  'docs/café.crv': '# Cafe\n',
  'docs/ref/index.crv': '---\ntitle: Ref\nredirectFrom: /old-ref\nnext:\n  text: Guide\n  link: /guide\n---\nText.\n',
  'docs/de/index.crv': '# Start\n',
  'docs/de/guide.crv': '# Anleitung\n',
  'public/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
}

const config = (cleanUrls: boolean): UserConfig => ({
  title: 'T',
  hostname: 'https://example.com',
  base: '/docs/',
  srcDir: 'docs',
  outDir: 'out',
  cleanUrls,
  routeManifest: false,
  feed: {},
  redirects: { '/old': '/guide/', ...(cleanUrls ? {} : { '/guide.html': '/guide' }) },
  locales: { '/': { lang: 'en', label: 'English' }, '/de/': { lang: 'de', label: 'Deutsch' } },
  extensions: [sitemap({ hostname: 'https://example.com' }), llmsTxt()],
  themeConfig: {
    nav: [{ text: 'Guide', link: '/guide' }, { text: 'More', items: [{ text: 'V', link: '/v1.2' }] }],
    sidebar: {
      '/': [{ text: 'G', items: [
        { text: 'Guide', link: '/guide' },
        { text: 'Next', link: 'https://example.org/' },
        { text: 'Version', link: '/v1.2' },
      ] }],
    },
  },
})

async function build(root: string, cleanUrls: boolean): Promise<string> {
  return (await buildSite({ root, config: config(cleanUrls) })).outDir
}

const out = (dir: string, path: string) => readFile(resolve(dir, path), 'utf8')

/** Every site link of every emitted file, resolved by the preview server. */
async function deadLinks(dir: string, cleanUrls: boolean, files: string[]): Promise<string[]> {
  const dead: string[] = []
  for (const file of files) {
    const text = await out(dir, file)
    for (const [, href] of text.matchAll(/(?:href="|content="0; url=|<loc>|<link>|\]\()(?:https:\/\/example\.com)?(\/[^"<)]*)/g)) {
      const response = await mapStaticRequest('GET', href!, dir, { cleanUrls, base: '/docs/' })
      if (response.status !== 200) dead.push(`${file}: ${href}`)
    }
  }
  return dead
}

describe('published URLs', () => {
  it('names the .html file in every link when clean URLs are off', async () => {
    const dir = await build(await site(PAGES), false)
    const guide = await out(dir, 'guide.html')

    expect(guide).toContain('<a href="/docs/v1.2.html?a=b#c">v</a>')
    expect(guide).toContain('<a href="/docs/ref/">r</a>')
    expect(guide).toContain('<a href="/docs/caf%C3%A9.html">c</a>')
    expect(guide).toContain('<a href="/docs/v1.2.html">based</a>')
    expect(guide).toContain('<a href="/docs/logo.svg">logo</a>')
    expect(guide).toContain('href="https://example.org/guide"')
    expect(guide).toContain('<link rel="canonical" href="https://example.com/docs/guide.html">')
    expect(guide).toContain('<a class="site-nav__link" href="/docs/guide.html" aria-current="page">')
    expect(guide).toContain('href="/docs/de/guide.html"')
    expect(await out(dir, 'index.html')).toContain('href="/docs/guide.html#start"')
    expect(await out(dir, 'old.html')).toContain('url=/docs/guide.html"')
    expect(await out(dir, '_redirects')).toBe('/old /guide.html 301\n/old-ref /ref/ 301\n')

    const files = ['index.html', 'guide.html', 'v1.2.html', 'ref/index.html', 'de/guide.html', '404.html', 'old.html', 'old-ref.html', 'sitemap.xml', 'llms.txt', 'feed.xml']
    expect(await deadLinks(dir, false, files)).toEqual([])
    const index = JSON.parse(await out(dir, 'assets/search-index.json')) as { records: { route: string; url?: string }[] }
    expect(index.records.find((record) => record.route === '/guide')?.url).toBe('/guide.html')
    expect(index.records.find((record) => record.route === '/ref/')).not.toHaveProperty('url')
  })

  it('links to routes and serves every one of them when clean URLs are on', async () => {
    const dir = await build(await site(PAGES), true)
    expect(await out(dir, 'guide/index.html')).toContain('<a href="/docs/v1.2?a=b#c">v</a>')
    const files = ['index.html', 'guide/index.html', 'v1.2/index.html', 'ref/index.html', 'de/guide/index.html', 'old/index.html', 'sitemap.xml', 'llms.txt', 'feed.xml']
    expect(await deadLinks(dir, true, files)).toEqual([])
    expect(await out(dir, 'assets/search-index.json')).not.toContain('"url"')
  })

  it('escapes characters of a file name that mean something in a URL', () => {
    expect(publicPath('/C#', false)).toBe('/C%23.html')
    expect(publicPath('/100%', true)).toBe('/100%25')
    const routes = new Set(['/C#', '/100%', '/ref/', '/guide', '/guide#start'])
    expect(publicLink('/guide#start', routes, false)).toBe('/guide.html#start')
    expect(publicLink('/100%#start', routes, false)).toBe('/100%25.html#start')
    expect(publicLink('/C%23#top', routes, false)).toBe('/C%23.html#top')
    expect(publicLink('/100%', routes, false)).toBe('/100%25.html')
    expect(publicLink('/ref%2F', routes, false)).toBe('/ref%2F')
  })

  it.each([true, false])('reaches a page with an escape or a ? in its name with cleanUrls %s', async (cleanUrls) => {
    const root = await site({
      'docs/index.crv': '# Home\n\n[a](/a%20b) [b](/a%2520b) [c](/what%3F) [d](/100%#top) [e](/x%20y) [f](/x%2520y)\n',
      'docs/a%20b.crv': '---\nredirectFrom: /was-a\n---\n# A\n',
      'docs/what?.crv': '---\nredirectFrom: /was-what\n---\n# What\n',
      'docs/100%.crv': '# P\n',
      'docs/x y.crv': '# Space\n',
      'docs/x%20y.crv': '# Escape\n',
      'docs/blog/why?.crv': '---\ntitle: Why\ndate: 2026-01-01\n---\n# Why\n',
    })
    const themeConfig = { sidebar: { '/': [{ text: 'All', generate: '/' }] } }
    const dir = (await buildSite({ root, config: { ...config(cleanUrls), locales: {}, redirects: {}, themeConfig, blog: { dir: 'blog', route: '/blog/' } } })).outDir
    const file = (route: string) => (cleanUrls ? `${route}/index.html` : `${route}.html`)
    const home = await out(dir, 'index.html')
    const end = cleanUrls ? '' : '.html'
    expect([...home.matchAll(/<a href="\/docs([^"]*)">[a-f]<\/a>/g)].map((match) => match[1])).toEqual([
      `/a%2520b${end}`, `/a%2520b${end}`, `/what%3F${end}`, `/100%25${end}#top`, `/x%20y${end}`, `/x%2520y${end}`,
    ])
    const files = ['index.html', 'blog/index.html', file('was-a'), file('was-what'), 'sitemap.xml', 'llms.txt', 'feed.xml']
    expect(await deadLinks(dir, cleanUrls, files)).toEqual([])
  })

  it.each([true, false])('opens the section a frontmatter link names, not a page with a # in its name, with cleanUrls %s', async (cleanUrls) => {
    const action = (link: string) => `    - text: ${link}\n      link: ${link}\n`
    const root = await site({
      'docs/index.crv': `---\ntitle: Home\nlayout: home\nhero:\n  actions:\n${action('/guide#start')}${action('/C#')}---\n`,
      'docs/guide.crv': '# Guide\n\n## Start\n',
      'docs/guide#start.crv': '# Other\n',
      'docs/C#.crv': '---\nnext:\n  text: N\n  link: /guide#start\n---\n# C\n',
    })
    const themeConfig = { sidebar: { '/': [{ text: 'All', generate: '/' }] } }
    const dir = (await buildSite({ root, config: { ...config(cleanUrls), locales: {}, redirects: {}, themeConfig } })).outDir
    const end = cleanUrls ? '' : '.html'
    const home = await out(dir, 'index.html')
    expect([...home.matchAll(/home-hero__action--alt" href="([^"]*)"/g)].map((match) => match[1])).toEqual([`/docs/guide${end}#start`, `/docs/C%23${end}`])
    const page = await out(dir, cleanUrls ? 'C#/index.html' : 'C#.html')
    expect(page).toContain(`rel="next" href="/docs/guide${end}#start"`)
    expect(page).toContain(`<a href="/docs/guide%23start${end}">Other</a>`)
  })

  it('leaves the links to a published file to that file', async () => {
    const root = await site({
      'docs/index.crv': '---\ntitle: Home\nlayout: home\nhero:\n  actions:\n    - text: Go\n      link: /logo.svg#icon\n---\n[file](/logo.svg) [page](/logo.svg.html)\n',
      'docs/logo.svg.crv': '# Logo\n',
    })
    const themeConfig = { sidebar: { '/': [{ text: 'All', generate: '/' }] } }
    const user = { ...config(false), locales: {}, redirects: {}, themeConfig }
    const run = async () => {
      const renderCache = await PersistentRenderCache.load({ file: resolve(root, 'cache.json'), root, global: 'same' })
      await buildSite({ root, config: user, renderCache })
      await renderCache.save()
      return out(resolve(root, 'out'), 'index.html')
    }
    expect(await run()).toContain('<a href="/docs/logo.svg.html">file</a>')
    await mkdir(resolve(root, 'public'))
    await writeFile(resolve(root, 'public/logo.svg'), '<svg/>')
    const home = await run()
    expect(home).toContain('<a href="/docs/logo.svg">file</a>')
    expect(home).toContain('<a href="/docs/logo.svg.html">page</a>')
    expect(home).toContain('href="/docs/logo.svg#icon">Go</a>')
    expect(await out(resolve(root, 'out'), 'logo.svg.html')).toContain('<a href="/docs/logo.svg.html" aria-current="page">Logo</a>')
  })

  it('leaves a link to a section of a published file when a page has that name', () => {
    const routes = new Set(['/logo.svg#icon'])
    const files = filesAtRoutes(['logo.svg', 'other.svg'], routes)
    expect([...files]).toEqual(['/logo.svg'])
    expect(leadsToFile('/logo.svg#icon', files)).toBe(true)
    expect(publicLink('/logo.svg#icon', routes, false, files)).toBe('/logo.svg#icon')
  })

  it.each([true, false])('leaves an encoded link to the published file it leads to with cleanUrls %s', async (cleanUrls) => {
    const root = await site({
      'docs/index.crv': '---\nnext:\n  text: N\n  link: /a%20b.svg\n---\n# Home\n\n[file](/a%20b.svg) [page](/a%2520b.svg)\n',
      'docs/a%20b.svg.crv': '# Page\n',
      'public/a b.svg': '<svg/>',
    })
    const user = { ...config(cleanUrls), locales: {}, redirects: {}, themeConfig: { sidebar: {} } }
    const home = await out((await buildSite({ root, config: user })).outDir, 'index.html')
    expect(home).toContain('<a href="/docs/a%20b.svg">file</a>')
    expect(home).toContain(`<a href="/docs/a%2520b.svg${cleanUrls ? '' : '.html'}">page</a>`)
    expect(home).toContain('rel="next" href="/docs/a%20b.svg"')
  })

  it('links the pages beside published files from the blog and from prev and next', async () => {
    const root = await site({
      'docs/index.crv': '---\nnext:\n  text: N\n  link: /blog/test.svg.html\nprev:\n  text: P\n  link: /blog/test.svg\n---\n# Home\n',
      'docs/blog/test.svg.crv': '---\ntitle: Post\ndate: 2026-01-01\n---\n# Post\n',
      'docs/blog/a.crv': '---\ntitle: PostA\ndate: 2026-01-02\n---\n# A\n',
      'docs/blog/a.html.crv': '---\ntitle: PostB\ndate: 2026-01-03\n---\n# B\n',
      'public/blog/test.svg': '<svg/>',
    })
    const user = { ...config(false), locales: {}, redirects: {}, themeConfig: { sidebar: {} }, blog: { dir: 'blog', route: '/blog/' } }
    const dir = (await buildSite({ root, config: user })).outDir
    const list = await out(dir, 'blog/index.html')
    expect(list).toContain('<a href="/docs/blog/test.svg.html">Post</a>')
    expect(list).toContain('<a href="/docs/blog/test.svg.html">Read more</a>')
    expect(list).toContain('<a href="/docs/blog/a.html">PostA</a>')
    expect(list).toContain('<a href="/docs/blog/a.html.html">PostB</a>')
    const home = await out(dir, 'index.html')
    expect(home).toContain('rel="next" href="/docs/blog/test.svg.html"')
    expect(home).toContain('rel="prev" href="/docs/blog/test.svg"')
    await writeFile(resolve(root, 'docs/index.crv'), '---\nnext:\n  text: N\n  link: /blog/none.html\n---\n# Home\n')
    await expect(buildSite({ root, config: user })).rejects.toThrow('dead frontmatter prev/next')
  })

  it('links a page with a # in its name from the navigation', async () => {
    const root = await site({ 'docs/index.crv': '# Home\n', 'docs/C#.crv': '# C sharp\n' })
    const user = { ...config(false), locales: {}, redirects: {}, themeConfig: { sidebar: { '/': [{ text: 'G', items: [{ text: 'C', link: '/C#' }] }] } } }
    await buildSite({ root, config: user })
    expect(await out(resolve(root, 'out'), 'index.html')).toContain('<a href="/docs/C%23.html">C</a>')
  })

  it('keeps an internal link internal when it doubles the slash after the base', async () => {
    const root = await site({ 'docs/index.crv': '# Home\n\n[G](/docs//guide.html)\n', 'docs/guide.crv': '# Guide\n' })
    await buildSite({ root, config: { ...config(false), locales: {}, themeConfig: {}, redirects: {}, ignoreDeadLinks: true } })
    expect(await out(resolve(root, 'out'), 'index.html')).toContain('<a href="/docs//guide.html">G</a>')
  })

  it('renders cached links again when a page they name appears', async () => {
    const root = await site({ 'docs/index.crv': '# Home\n\n[New](/new)\n' })
    const user: UserConfig = { title: 'T', srcDir: 'docs', outDir: 'out', cleanUrls: false, routeManifest: false }
    const run = async (ignoreDeadLinks: boolean) => {
      const renderCache = await PersistentRenderCache.load({ file: resolve(root, 'cache.json'), root, global: 'same' })
      await buildSite({ root, config: { ...user, ignoreDeadLinks }, renderCache })
      await renderCache.save()
    }
    await run(true)
    await writeFile(resolve(root, 'docs/new.crv'), '# New\n')
    await run(false)
    expect(await out(resolve(root, 'out'), 'index.html')).toContain('<a href="/new.html">New</a>')
  })

  it('leaves external sidebar, footer and header links alone', async () => {
    const dir = await build(await site(PAGES), true)
    const guide = await out(dir, 'guide/index.html')
    expect(guide).not.toContain('/docshttps')
    expect(guide).toContain('<a class="page-nav__next" rel="next" href="https://example.org/">')
    const groups = [{ text: 'G', items: [{ text: 'A', link: 'https://a.example/' }, { text: 'B', link: '//b.example/' }, { text: 'C', link: '/c' }] }]
    expect([...sidebarHtml(groups, '/docs/', '/').matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual([
      'https://a.example/', '//b.example/', '/docs/c',
    ])
    expect(headerNavHtml([{ text: 'B', link: '//b.example/' }], '/docs/', '/')).toContain('href="//b.example/"')
  })

  it('lints a custom 404 page', async () => {
    const root = await site({ 'docs/index.crv': '# Home\n', 'docs/404.crv': '# Page\n\nSee </#absent>.\n' })
    await expect(buildSite({ root, config: { title: 'T', srcDir: 'docs', outDir: 'out', routeManifest: false } })).rejects.toThrow(
      /404\.crv:3:5 broken-crossref/,
    )
  })
})
