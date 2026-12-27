import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { buildSite } from '../src/build.js'

it('accepts links to public files and leaves external navigation links alone', async () => {
  const root = await mkdtemp(resolve(tmpdir(), 'cp-links-'))
  const files = {
    'docs/index.crv': '# Home\n\n[Logo](/files/logo.svg) [Guide](/guide/)\n',
    'docs/guide.crv': '# Guide\n',
    'public/files/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
  }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(resolve(root, path)), { recursive: true })
    await writeFile(resolve(root, path), text)
  }
  const items = [{ text: 'Guide', link: '/guide' }, { text: 'Next', link: 'https://example.org/' }, { text: 'Other', link: '//b.example/' }]
  const { outDir } = await buildSite({
    root,
    config: { title: 'T', base: '/docs/', srcDir: 'docs', outDir: 'out', routeManifest: false, themeConfig: { sidebar: { '/': [{ text: 'G', items }] } } },
  })
  const guide = await readFile(resolve(outDir, 'guide/index.html'), 'utf8')
  expect(guide).toContain('<a class="page-nav__next" rel="next" href="https://example.org/">')
  expect(guide).toContain('<a href="https://example.org/">Next</a>')
  expect(guide).toContain('<a href="//b.example/">Other</a>')
})
