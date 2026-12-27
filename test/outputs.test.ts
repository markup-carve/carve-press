import { afterEach, describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { buildSite } from '../src/build.js'
import { checkSite } from '../src/check.js'
import type { SiteExtension, UserConfig } from '../src/config.js'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function site(files: Record<string, string> = {}, config: Partial<UserConfig> = {}) {
  const base = await mkdtemp(resolve(tmpdir(), 'cp-outputs-'))
  roots.push(base)
  const root = resolve(base, 'project')
  const write = async (name: string, content: string): Promise<void> => {
    await mkdir(dirname(resolve(root, name)), { recursive: true })
    await writeFile(resolve(root, name), content)
  }
  await write('docs/index.crv', '# Home\n')
  for (const [name, content] of Object.entries(files)) await write(name, content)
  const siteConfig = { title: 'Site', routeManifest: false, themeConfig: { sidebar: {} }, ...config } as UserConfig
  const lists = resolve(root, 'node_modules/.cache/carve-press')
  return {
    root,
    write,
    remove: (name: string) => rm(resolve(root, name)),
    build: async (more: Partial<UserConfig> = {}) => (await buildSite({ root, config: { ...siteConfig, ...more } })).removed,
    check: () => checkSite({ root, config: siteConfig }),
    out: (name: string) => resolve(root, 'dist', name),
    list: async () => resolve(lists, (await readdir(lists))[0]!),
    lists,
  }
}

const old = { 'docs/old.crv': '# Old\n', 'public/old.svg': '<svg/>' }

async function removeOld(remove: (name: string) => Promise<void>): Promise<void> {
  for (const name of Object.keys(old)) await remove(name)
}

describe('files of earlier builds', () => {
  it('removes pages, public files, redirects and hashed assets that a build no longer writes', async () => {
    const { build, write, remove, out } = await site({ ...old, 'theme.css': 'a{}' }, { theme: { css: 'theme.css' } })
    expect(await build({ redirects: { '/gone': '/old' } })).toEqual([])
    const [style] = (await readdir(out('assets'))).filter((name) => name.startsWith('style.'))
    await removeOld(remove)
    await write('theme.css', 'b{}')
    expect(await build()).toEqual(['_redirects', `assets/${style}`, 'gone/index.html', 'old.svg', 'old/index.html'])
    expect(existsSync(out('old/index.html'))).toBe(false)
    expect(existsSync(out('index.html'))).toBe(true)
    expect(await build()).toEqual([])
  })

  it('keeps a file it did not write and one that changed since', async () => {
    const { build, remove, out } = await site(old)
    await build()
    await writeFile(out('CNAME'), 'docs.example.org\n')
    await writeFile(out('old/index.html'), 'edited')
    await removeOld(remove)
    expect(await build()).toEqual(['old.svg'])
    expect(await readFile(out('old/index.html'), 'utf8')).toBe('edited')
    expect(existsSync(out('CNAME'))).toBe(true)
    // It is no longer listed, so writing the first content again does not bring it back.
    expect(await build()).toEqual([])
  })

  it.each([
    ['missing', undefined],
    ['no JSON', '{"format":1,"files":{"old.svg'],
    ['of another format', JSON.stringify({ format: 2, files: {} })],
    ['holding a value that is no hash', '1'],
    ['holding a cut hash', '"ab12"'],
  ])('removes nothing when the list is %s', async (_, damaged) => {
    const { build, remove, out, list } = await site(old)
    await build()
    const file = await list()
    if (damaged === undefined) await rm(file)
    else if (!damaged.startsWith('{')) await writeFile(file, (await readFile(file, 'utf8')).replace(/"index\.html":"\w+"/, `"index.html":${damaged}`))
    else await writeFile(file, damaged)
    await removeOld(remove)
    expect(await build()).toEqual([])
    expect(existsSync(out('old.svg'))).toBe(true)
  })

  it('removes nothing outside the output folder', async () => {
    const { root, build, write, remove, out, list } = await site(old)
    await write('secret.txt', '<svg/>')
    await build()
    const file = await list()
    const text = await readFile(file, 'utf8')
    await removeOld(remove)
    for (const path of ['../secret.txt', 'old/../../secret.txt', resolve(root, 'secret.txt')]) {
      await writeFile(file, text.replace('"old.svg"', JSON.stringify(path)))
      expect(await build()).toEqual([])
    }
    expect(existsSync(resolve(root, 'secret.txt'))).toBe(true)
    expect(existsSync(out('old/index.html'))).toBe(true)
  })

  it('does not follow a link in the output folder', async () => {
    const { root, build, remove, out } = await site(old)
    await build()
    await rename(out('old'), resolve(root, 'elsewhere'))
    await symlink(resolve(root, 'elsewhere'), out('old'))
    await rename(out('old.svg'), resolve(root, 'real.svg'))
    await symlink(resolve(root, 'real.svg'), out('old.svg'))
    await removeOld(remove)
    expect(await build()).toEqual([])
    expect(existsSync(resolve(root, 'elsewhere/index.html'))).toBe(true)
    expect(existsSync(out('old.svg'))).toBe(true)
  })

  it('works in an output folder that is itself a link', async () => {
    const { root, build, remove, out } = await site(old)
    await mkdir(resolve(root, 'real'))
    await symlink(resolve(root, 'real'), resolve(root, 'dist'))
    await build()
    await removeOld(remove)
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
    expect(existsSync(out('index.html'))).toBe(true)
  })

  it('keeps a file that a site extension writes with the same content', async () => {
    const { build, remove, out } = await site(old)
    await build()
    await removeOld(remove)
    const copy: SiteExtension = {
      name: 'copy',
      setup: (bus) => bus.on('buildCompleted', ({ outDir }) => writeFile(resolve(outDir, 'old.svg'), '<svg/>')),
    }
    expect(await build({ extensions: [copy] })).toEqual(['old/index.html'])
    expect(existsSync(out('old.svg'))).toBe(true)
  })

  it('removes a file that a site extension listed', async () => {
    const { build, out } = await site()
    const extra: SiteExtension = {
      name: 'extra',
      setup: (bus) =>
        bus.on('buildCompleted', async ({ outDir, outputs }) => {
          await writeFile(resolve(outDir, 'extra.json'), '{}')
          outputs?.add(resolve(outDir, 'extra.json'))
        }),
    }
    await build({ extensions: [extra] })
    expect(await build()).toEqual(['extra.json'])
    expect(existsSync(out('extra.json'))).toBe(false)
  })

  it('keeps no list where the output folder holds the sources', async () => {
    const { root, build, remove, lists } = await site(old)
    await build({ outDir: '.' })
    await build({ outDir: 'docs' })
    await removeOld(remove)
    expect(await build({ outDir: '.' })).toEqual([])
    expect(await build({ outDir: 'docs' })).toEqual([])
    expect(existsSync(lists)).toBe(false)
    expect(existsSync(resolve(root, 'old.svg'))).toBe(true)
  })

  it('leaves the output folder and the list alone when the site is only checked', async () => {
    const { build, check, remove, out, list } = await site(old)
    await build()
    const before = await readFile(await list(), 'utf8')
    await removeOld(remove)
    await check()
    expect(await readFile(await list(), 'utf8')).toBe(before)
    expect(existsSync(out('old.svg'))).toBe(true)
  })

  it('removes nothing in a failed build and what it left in the next one', async () => {
    const { build, write, remove, out } = await site(old)
    await build()
    await removeOld(remove)
    await write('docs/bad.crv', '[dead](/nowhere)\n')
    await write('public/draft.svg', '<svg/>')
    await expect(build()).rejects.toThrow()
    expect(existsSync(out('old.svg')) && existsSync(out('draft.svg'))).toBe(true)
    await remove('docs/bad.crv')
    await remove('public/draft.svg')
    expect(await build()).toEqual(['draft.svg', 'old.svg', 'old/index.html'])
  })

  it('does not claim a file that something else changed during the build', async () => {
    const { build, remove, out } = await site(old)
    const edit: SiteExtension = {
      name: 'edit',
      setup: (bus) => bus.on('buildCompleted', ({ outDir }) => writeFile(resolve(outDir, 'old.svg'), 'edited')),
    }
    await build({ extensions: [edit] })
    await removeOld(remove)
    expect(await build()).toEqual(['old/index.html'])
    expect(await readFile(out('old.svg'), 'utf8')).toBe('edited')
  })

  it('removes a file that a site extension changed and listed', async () => {
    const { build, remove } = await site(old)
    const minify: SiteExtension = {
      name: 'minify',
      setup: (bus) =>
        bus.on('buildCompleted', async ({ outDir, outputs }) => {
          await writeFile(resolve(outDir, 'old.svg'), 'small')
          outputs?.add(resolve(outDir, 'old.svg'))
        }),
    }
    await build({ extensions: [minify] })
    await removeOld(remove)
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
  })

  it('keeps a file that a site extension writes before the build does', async () => {
    const { root, build, remove, out } = await site(old)
    await build()
    await removeOld(remove)
    const early: SiteExtension = {
      name: 'early',
      setup: (bus) =>
        bus.on('buildStarted', async ({ config }) => {
          await writeFile(resolve(root, 'dist/old.svg'), '<svg/>')
          config.publicDir = 'other'
        }),
    }
    expect(await build({ extensions: [early] })).toEqual(['old/index.html'])
    expect(existsSync(out('old.svg'))).toBe(true)
  })

  it('looks at the folders a buildStarted handler sets', async () => {
    const { build, remove, out } = await site({ 'public/sub/x.svg': '<svg/>' })
    await build()
    await remove('public/sub/x.svg')
    const move: SiteExtension = {
      name: 'move',
      setup: (bus) => bus.on('buildStarted', ({ config }) => void (config.publicDir = 'dist/sub')),
    }
    expect(await build({ extensions: [move] })).toEqual([])
    expect(existsSync(out('sub/x.svg'))).toBe(true)
  })

  it('keeps an old file that a new link leads to', async () => {
    const { build, remove, out } = await site(old)
    await build()
    await removeOld(remove)
    const link: SiteExtension = {
      name: 'link',
      setup: (bus) =>
        bus.on('buildCompleted', async ({ outDir, outputs }) => {
          await symlink('old.svg', resolve(outDir, 'alias.svg'))
          outputs?.add(resolve(outDir, 'alias.svg'))
        }),
    }
    expect(await build({ extensions: [link] })).toEqual(['old/index.html'])
    expect(existsSync(out('alias.svg'))).toBe(true)
    expect(await build()).toEqual([])
    expect(await build()).toEqual([])
    await rm(out('alias.svg'))
    expect(await build()).toEqual(['old.svg'])
  })

  it('does not claim a file that replaced a link', async () => {
    const { build, remove, out } = await site(old)
    const link: SiteExtension = {
      name: 'link',
      setup: (bus) =>
        bus.on('buildCompleted', async ({ outDir, outputs }) => {
          await symlink('old.svg', resolve(outDir, 'alias.svg'))
          outputs?.add(resolve(outDir, 'alias.svg'))
        }),
    }
    await build({ extensions: [link] })
    await build()
    await rm(out('alias.svg'))
    await writeFile(out('alias.svg'), '<svg/>')
    await removeOld(remove)
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
    expect(existsSync(out('alias.svg'))).toBe(true)
  })

  it('leaves it to a buildStarted handler to create the output folder', async () => {
    const { root, build, remove } = await site(old)
    await mkdir(resolve(root, 'real'))
    const prepare: SiteExtension = {
      name: 'prepare',
      setup: (bus) => bus.on('buildStarted', () => symlink(resolve(root, 'real'), resolve(root, 'dist'))),
    }
    await build({ extensions: [prepare] })
    await removeOld(remove)
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
  })

  it('only adds to the list when a buildStarted handler points the output folder elsewhere', async () => {
    const { root, build, remove } = await site(old)
    await build({ outDir: 'real' })
    await removeOld(remove)
    const point: SiteExtension = {
      name: 'point',
      setup: (bus) => bus.on('buildStarted', () => symlink(resolve(root, 'real'), resolve(root, 'dist'))),
    }
    expect(await build({ extensions: [point] })).toEqual([])
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
  })

  it('does not claim a file that a handler restored while it moved the output folder', async () => {
    const { root, write, build, remove } = await site(old)
    await build({ outDir: 'real' })
    await write('public/old.svg', '<svg>new</svg>')
    const point: SiteExtension = {
      name: 'point',
      setup: (bus) => {
        bus.on('buildStarted', () => symlink(resolve(root, 'real'), resolve(root, 'dist')))
        bus.on('buildCompleted', () => writeFile(resolve(root, 'real/old.svg'), '<svg/>'))
      },
    }
    await build({ extensions: [point] })
    await removeOld(remove)
    expect(await build()).toEqual(['old/index.html'])
  })

  it('knows the written files of a folder that a handler chose when nothing is removed', async () => {
    const { root } = await site()
    let known: boolean | undefined
    const move: SiteExtension = {
      name: 'move',
      setup: (bus) => {
        bus.on('buildStarted', ({ config }) => void (config.outDir = 'moved'))
        bus.on('buildCompleted', ({ outDir, outputs }) => void (known = outputs?.has(resolve(outDir, 'index.html'))))
      },
    }
    await buildSite({ root, config: { title: 'Site', routeManifest: false, extensions: [move] }, removeStale: false })
    expect(known).toBe(true)
  })

  it('renews its own robots.txt but not one that was put there', async () => {
    const { build, out } = await site()
    const robots = () => readFile(out('robots.txt'), 'utf8')
    await build()
    await build({ hostname: 'https://example.org' })
    expect(await robots()).toContain('Sitemap: https://example.org/sitemap.xml')
    await writeFile(out('robots.txt'), 'mine')
    await build()
    await build()
    expect(await robots()).toBe('mine')
  })
})
