import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, link, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { buildSite } from '../src/build.js'
import { checkSite } from '../src/check.js'
import type { SiteExtension, UserConfig } from '../src/config.js'
import { withLock } from '../src/lock.js'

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
    ['no JSON', '{"format":2,"sources":{"docs":{"old.svg'],
    ['of another format', JSON.stringify({ format: 3, sources: {} })],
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

describe('a build whose sources or output are not as expected', () => {
  it('keeps the pages of a source folder that became a link', async () => {
    const { root, build } = await site({ ...old, 'docs/s/b.crv': '# B\n', 'public/i/x.svg': '<svg/>' })
    const at = (name: string): string => resolve(root, name)
    await build()
    await rename(at('docs'), at('real'))
    await symlink(at('real'), at('docs'))
    expect(await build()).toEqual([])
    // The build does not read a linked folder below srcDir or publicDir.
    await rename(at('real/s'), at('s'))
    await symlink(at('s'), at('real/s'))
    await rename(at('public/i'), at('i'))
    await symlink(at('i'), at('public/i'))
    expect(await build()).toEqual([])
    await rm(at('real/s'))
    expect(await build()).toEqual([])
    await rm(at('public/i'))
    expect(await build()).toEqual(['i/x.svg', 's/b/index.html'])
  })

  it('removes nothing when no page is left', async () => {
    const { build, remove, write, out } = await site(old, { ignoreDeadLinks: true })
    await build()
    await removeOld(remove)
    await remove('docs/index.crv')
    expect(await build()).toEqual([])
    expect(existsSync(out('old/index.html')) && existsSync(out('index.html'))).toBe(true)
    await expect(build({ srcDir: 'dosc' })).rejects.toThrow('cannot read content directory')
    await write('docs/index.crv', '# Home\n')
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
  })

  it('keeps a rewritten page whose folder became a link', async () => {
    const { root, build } = await site({ 'docs/guide/s/b.crv': '# B\n', 'docs/guide/c.crv': '# C\n' }, { rewrites: { 'guide/*': 'reference/*' } })
    await build()
    await rename(resolve(root, 'docs/guide/s'), resolve(root, 's'))
    await symlink(resolve(root, 's'), resolve(root, 'docs/guide/s'))
    expect(await build()).toEqual([])
  })

  it('cleans up where srcDir is the project folder', async () => {
    const { build, remove } = await site({ 'index.crv': '# H\n', 'old.crv': '# Old\n' }, { srcDir: '.', srcExclude: ['docs/**'] })
    await build()
    await remove('old.crv')
    expect(await build()).toEqual(['old/index.html'])
  })

  it('cleans up although the output holds an excluded page file', async () => {
    const { build, remove } = await site(
      { 'index.crv': '# H\n', 'old.crv': '# Old\n', 'public/example.crv': 'x\n' },
      { srcDir: '.', srcExclude: ['docs/**', 'dist/**', 'public/**'] },
    )
    await build()
    await remove('old.crv')
    expect(await build()).toEqual(['old/index.html'])
  })

  it.each([['group.crv', 'group.crv'], ['group', '**/page.crv']])('keeps the pages of the linked folder %s of which %s excludes a part', async (folder, glob) => {
    const { root, build } = await site({ [`docs/${folder}/intro.crv`]: '# P\n' }, { srcExclude: [glob] })
    await build()
    await rename(resolve(root, `docs/${folder}`), resolve(root, 'moved'))
    await symlink(resolve(root, 'moved'), resolve(root, `docs/${folder}`))
    expect(await build()).toEqual([])
  })

  it('stores the list of an output folder that a build creates again behind a link', async () => {
    const { root, build, write, remove } = await site({}, { outDir: 'alias/dist' })
    await mkdir(resolve(root, 'real'))
    await symlink(resolve(root, 'real'), resolve(root, 'alias'))
    await build()
    await rm(resolve(root, 'real/dist'), { recursive: true })
    await write('docs/new.crv', '# New\n')
    await build()
    await remove('docs/new.crv')
    expect(await build()).toEqual(['new/index.html'])
  })

  it.each([
    ['public/logo.svg', 'docs/index.crv'],
    ['docs/shared', 'public'],
    ['docs/broken', 'nowhere'],
  ])('names the link %s that turns the removal off', async (name, target) => {
    const { root, remove, out } = await site({ ...old, 'public/keep.svg': '<svg/>' })
    const config: UserConfig = { title: 'Site', routeManifest: false, themeConfig: { sidebar: {} } }
    await writeFile(resolve(root, 'carve-press.config.mjs'), `export default ${JSON.stringify(config)}\n`)
    const cli = resolve(import.meta.dirname, '../dist/cli.js')
    const run = () => spawnSync(process.execPath, [cli, 'build', '--root', root], { encoding: 'utf8' })
    expect(run().stderr).toBe('')
    await symlink(resolve(root, target), resolve(root, name))
    await removeOld(remove)
    const linked = run()
    expect(linked.stderr).toBe(`carve-press: files of earlier builds are not removed: ${name} is a link that the build does not read\n`)
    expect(linked.status).toBe(0)
    expect(existsSync(out('old.svg'))).toBe(true)
    expect(await buildSite({ root, config, removeStale: false })).not.toHaveProperty('unreadLink')
    await rm(resolve(root, name))
    expect(run().stdout).toContain('removed old.svg')
  }, 60_000)

  it('names a link that appears while the build runs', async () => {
    const { root, remove } = await site({ ...old, 'public/keep.svg': '<svg/>' })
    let isLinked = false
    const linking: SiteExtension = {
      name: 'linking',
      setup: (bus) => bus.on('buildCompleted', () => (isLinked ? symlink(resolve(root, 'docs/index.crv'), resolve(root, 'public/late.svg')) : undefined)),
    }
    const config: UserConfig = { title: 'Site', routeManifest: false, themeConfig: { sidebar: {} }, extensions: [linking] }
    await buildSite({ root, config })
    await removeOld(remove)
    isLinked = true
    expect(await buildSite({ root, config })).toMatchObject({ removed: [], unreadLink: 'public/late.svg' })
  }, 30_000)

  it('ignores a linked folder that is excluded as a whole', async () => {
    const { root, build, remove } = await site(old, { srcExclude: ['drafts/**'] })
    await mkdir(resolve(root, 'elsewhere'))
    await symlink(resolve(root, 'elsewhere'), resolve(root, 'docs/drafts'))
    await build()
    await removeOld(remove)
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
  })

  it('waits for another process that updates the list and removes nothing then', async () => {
    const { build, remove, list } = await site(old)
    await build()
    const file = await list()
    await removeOld(remove)
    const script = "const fs = require('fs'); setTimeout(() => { fs.appendFileSync(process.argv[1], ' '); fs.unlinkSync(process.argv[1] + '.lock') }, 2000)"
    await writeFile(`${file}.lock`, String(process.pid))
    const other = spawn(process.execPath, ['-e', script, file])
    const ended = new Promise((done) => other.on('close', done))
    expect(await build()).toEqual([])
    await ended
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
  }, 30_000)

  it('succeeds when the other build lets go of the list after more than ten seconds', async () => {
    const { build, remove, list } = await site(old)
    await build()
    const lock = `${await list()}.lock`
    await removeOld(remove)
    await writeFile(lock, `${hostname()}\n${process.pid}\nx`)
    setTimeout(() => void rm(lock), 13_000)
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
  }, 60_000)

  it('takes over the lock of a process that is gone, but no other', async () => {
    const { build, remove, list } = await site(old)
    await build()
    const lock = `${await list()}.lock`
    await removeOld(remove)
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    await writeFile(lock, `${hostname()}\n${gone}\nx`)
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
    await writeFile(lock, `${hostname()}\n${process.pid}\nx`)
    await expect(build()).rejects.toThrow('another build holds the list')
    await writeFile(lock, `elsewhere\n${gone}\nx`)
    await expect(build()).rejects.toThrow('another build holds the list')
  }, 90_000)

  it('names both files when a process ended while it took over a lock', async () => {
    const { root } = await site()
    const lock = resolve(root, 'list.lock')
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    await writeFile(lock, `${hostname()}\n${gone}\nx`)
    await writeFile(`${lock}.takeover`, '')
    await expect(withLock(lock, async () => undefined)).rejects.toMatchObject({ details: [`delete ${lock} and ${lock}.takeover if none is running`] })
  }, 30_000)

  it('removes nothing when the configured publicDir does not exist', async () => {
    const { root, build } = await site(old)
    await build()
    expect(await build({ publicDir: 'pubilc' })).toEqual([])
    await rm(resolve(root, 'public'), { recursive: true })
    expect(await build()).toEqual(['old.svg'])
  })

  it.each([
    ['folder', 'file', 'public/x/y.txt', 'public/x', 'x/y.txt'],
    ['file', 'folder', 'public/x', 'public/x/y.txt', 'x'],
    ['file', 'page', 'public/x', 'docs/x.crv', 'x'],
  ])('fails without a removal when a %s became a %s', async (_, __, before, after, left) => {
    const { root, build, write, remove, out } = await site({ ...old, [before]: 'x' })
    await build()
    await rm(resolve(root, 'public/x'), { recursive: true })
    await write(after, 'x\n')
    await removeOld(remove)
    await expect(build()).rejects.toThrow()
    expect(existsSync(out(left)) && existsSync(out('old/index.html'))).toBe(true)
  })

  it('keeps a page that another build wrote while this one ran', async () => {
    const { root, build, write, out } = await site()
    await build()
    let nested = false
    const during: SiteExtension = {
      name: 'during',
      setup: (bus) =>
        bus.on('buildCompleted', async () => {
          if (nested) return
          nested = true
          await write('docs/new.crv', '# New\n')
          await build()
        }),
    }
    expect(await build({ extensions: [during] })).toEqual([])
    expect(existsSync(out('new/index.html'))).toBe(true)
    await rm(resolve(root, 'docs/new.crv'))
    expect(await build()).toEqual(['new/index.html'])
  })

  it.each(['docs/old.crv', 'public/old.svg', 'docs/other.crv', 'docs/index.crv'])('removes nothing when %s changes while the build runs', async (name) => {
    const { build, remove, write } = await site(old)
    await build()
    await removeOld(remove)
    const during: SiteExtension = {
      name: 'during',
      setup: (bus) => bus.on('buildCompleted', async () => write(name, '# Home\n')),
    }
    expect(await build({ extensions: [during] })).toEqual([])
    if (name !== 'docs/index.crv') await remove(name)
    expect(await build()).toEqual(['old.svg', 'old/index.html'])
  })

  it.skipIf(process.platform === 'win32')('does not read a pipe that stands in the place of a file', async () => {
    const { build, remove, out } = await site(old)
    await build()
    await removeOld(remove)
    await rm(out('old.svg'))
    execFileSync('mkfifo', [out('old.svg')])
    expect(await build()).toEqual(['old/index.html'])
    expect(existsSync(out('old.svg'))).toBe(true)
  }, 20_000)

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('keeps a file it cannot read, and its entry', async () => {
    const { build, remove, out } = await site(old)
    await build()
    await removeOld(remove)
    await chmod(out('old.svg'), 0)
    expect(await build()).toEqual(['old/index.html'])
    await chmod(out('old.svg'), 0o644)
    expect(await build()).toEqual(['old.svg'])
  })
})

describe('builds of two source folders into one output folder', () => {
  const two = { 'docs/a.crv': '# A\n', 'docs/b.crv': '# B\n', 'v1/index.crv': '# V1\n', 'v1/c.crv': '# C\n', 'v1/d.crv': '# D\n' }
  const v1 = { srcDir: 'v1' }

  it('removes a deleted or renamed page of its own source folder only', async () => {
    const { root, build, remove, out } = await site(two)
    expect([await build(), await build(v1)]).toEqual([[], []])
    await remove('docs/a.crv')
    await rename(resolve(root, 'docs/b.crv'), resolve(root, 'docs/b2.crv'))
    expect(await build()).toEqual(['a/index.html', 'b/index.html'])
    await remove('v1/c.crv')
    await rename(resolve(root, 'v1/d.crv'), resolve(root, 'v1/d2.crv'))
    expect(await build(v1)).toEqual(['c/index.html', 'd/index.html'])
    expect(existsSync(out('b2/index.html')) && existsSync(out('d2/index.html'))).toBe(true)
    expect([await build(), await build(v1)]).toEqual([[], []])
  })

  it('takes over the files of a source folder that was renamed', async () => {
    const { root, build, remove, out } = await site(two)
    await build()
    await build(v1)
    await rename(resolve(root, 'docs'), resolve(root, 'content'))
    await remove('content/a.crv')
    const content = { srcDir: 'content' }
    expect(await build(content)).toEqual(['a/index.html'])
    expect(existsSync(out('c/index.html'))).toBe(true)
    await remove('content/b.crv')
    expect(await build(content)).toEqual(['b/index.html'])
  })

  it('takes over the files of a renamed source folder after a failed build', async () => {
    const { root, build, write, remove } = await site(two)
    await build()
    await rename(resolve(root, 'docs'), resolve(root, 'content'))
    await remove('content/a.crv')
    const content = { srcDir: 'content' }
    await write('content/bad.crv', '[x](/none)\n\n# Bad\n')
    await expect(build(content)).rejects.toThrow('dead internal link')
    await remove('content/bad.crv')
    expect(await build(content)).toEqual(['a/index.html'])
  })

  it.each([['docs', 'v9', 'v9'], ['.', 'v9', 'v9/docs']])('keeps the files of a source folder reached through a link that is gone (%s)', async (target, name, srcDir) => {
    const { root, build, out } = await site(two)
    await symlink(target, resolve(root, name))
    await build({ srcDir, rewrites: { 'a.crv': '/archive/a' } })
    await build()
    await rm(resolve(root, name))
    expect(await build()).toEqual([])
    expect(existsSync(out('archive/a/index.html'))).toBe(true)
  })

  it('keeps the files of a linked source folder beside a linked project folder', async () => {
    const { root } = await site()
    const base = dirname(root)
    for (const dir of ['real/v9', 'links']) await mkdir(resolve(base, dir), { recursive: true })
    for (const name of ['index', 'a']) await writeFile(resolve(base, `real/v9/${name}.crv`), `# ${name}\n`)
    await rename(root, resolve(base, 'real/project'))
    for (const name of ['project', 'v9']) await symlink(`../real/${name}`, resolve(base, 'links', name))
    const build = async (config: Partial<UserConfig>) =>
      (await buildSite({ root: resolve(base, 'links/project'), config: { title: 'Site', routeManifest: false, themeConfig: { sidebar: {} }, ...config } })).removed
    await build({ srcDir: '../v9', rewrites: { 'a.crv': '/archive/a' } })
    await rm(resolve(base, 'links/v9'))
    expect(await build({ srcDir: '../../real/v9' })).toEqual([])
  })

  it('keeps the files of a source folder that is gone or was renamed and made again', async () => {
    const { root, build, write, out } = await site({ ...two, 'v2/index.crv': '# V2\n' })
    await build()
    await rm(resolve(root, 'docs'), { recursive: true })
    expect(await build({ srcDir: 'v2' })).toEqual([])
    await build(v1)
    await rename(resolve(root, 'v1'), resolve(root, 'v3'))
    await write('v1/index.crv', '# V1\n')
    await rm(resolve(root, 'v3/c.crv'))
    expect(await build({ srcDir: 'v3' })).toEqual([])
    expect(existsSync(out('a/index.html')) && existsSync(out('c/index.html'))).toBe(true)
  })

  it('leaves a page that both write to the last writer', async () => {
    const { build, write, remove, out } = await site({ ...two, 'v1/a.crv': '# Other A\n' })
    await build()
    await build(v1)
    await remove('docs/a.crv')
    expect(await build()).toEqual([])
    expect(await readFile(out('a/index.html'), 'utf8')).toContain('Other A')
    await write('docs/a.crv', '# A\n')
    await build()
    await remove('v1/a.crv')
    expect(await build(v1)).toEqual([])
    await remove('docs/a.crv')
    expect(await build()).toEqual(['a/index.html'])
  })

  it('keeps a style sheet until neither source folder uses it', async () => {
    const { build, write, out } = await site({ ...two, 'theme.css': 'a{}' })
    const theme = { theme: { css: 'theme.css' } }
    await build(theme)
    await build({ ...v1, ...theme })
    const sheet = (await readdir(out('.'), { recursive: true })).find((name) => /style\..*css$/.test(name))!
    await write('theme.css', 'b{}')
    expect(await build({ ...v1, ...theme })).toEqual([])
    expect(await readFile(out('a/index.html'), 'utf8')).toContain(sheet)
    expect(await build(theme)).toEqual([sheet])
  })

  it('knows what the other source folder wrote while this build ran', async () => {
    const { build, write, out } = await site({ ...two, 'theme.css': 'a{}' })
    const theme = { theme: { css: 'theme.css' } }
    const during: SiteExtension = {
      name: 'during',
      setup: (bus) => bus.on('buildStarted', async () => void (await build({ ...v1, ...theme }))),
    }
    await build({ ...theme, extensions: [during] })
    await write('theme.css', 'b{}')
    expect(await build(theme)).toEqual([])
    expect(await build({ ...v1, ...theme })).toHaveLength(1)
    expect(existsSync(out('c/index.html'))).toBe(true)
  })

  it.each([['the same', 'x'], ['another', 'y']])('removes a file with two names and %s content after its last writer, as where case is ignored', async (_, content) => {
    const { build, remove, out } = await site({ ...two, 'public/a.txt': 'x', 'other/b.txt': content })
    const other = { ...v1, publicDir: 'other' }
    await build()
    await link(out('a.txt'), out('b.txt'))
    await build(other)
    await remove('public/a.txt')
    expect(await build()).toEqual([])
    await remove('other/b.txt')
    expect(await build(other)).toEqual(['b.txt'])
  })

  it('keeps the entries of both builds when they run at the same time', async () => {
    const { build, remove, lists } = await site(two)
    await Promise.all([build(), build(v1)])
    expect((await readdir(lists)).filter((name) => name.endsWith('.tmp'))).toEqual([])
    await remove('docs/a.crv')
    await remove('v1/c.crv')
    expect([await build(), await build(v1)]).toEqual([['a/index.html'], ['c/index.html']])
  })

  it('keeps a file that a link of the other source folder leads to', async () => {
    const { build, remove, out } = await site({ ...two, 'public/alias.txt': 'x', 'other/target.txt': 'x' })
    const other = { ...v1, publicDir: 'other' }
    await mkdir(out('.'), { recursive: true })
    await writeFile(out('target.txt'), 'x')
    await symlink('target.txt', out('alias.txt'))
    await build()
    await build(other)
    await remove('public/alias.txt')
    await build()
    await remove('other/target.txt')
    expect(await build(other)).toEqual([])
    expect(await readFile(out('alias.txt'), 'utf8')).toBe('x')
  })

  it('leaves a file to its writer when an extension of the other build links to it', async () => {
    const { build, remove, out } = await site({ ...two, 'public/l.txt': 'l', 'other/t.txt': 't' })
    const other = { ...v1, publicDir: 'other' }
    await build(other)
    const relink: SiteExtension = {
      name: 'relink',
      setup: (bus) =>
        bus.on('buildCompleted', async () => {
          await rm(out('l.txt'))
          await symlink('t.txt', out('l.txt'))
        }),
    }
    await build({ extensions: [relink] })
    await rm(out('l.txt'))
    await remove('other/t.txt')
    expect(await build(other)).toEqual(['t.txt'])
  })

  it('claims a file for neither build when something else changed it', async () => {
    const { build, remove, out } = await site({ ...two, 'public/n.txt': 'y', 'other/n.txt': 'x' })
    const other = { ...v1, publicDir: 'other' }
    await build(other)
    const restore: SiteExtension = {
      name: 'restore',
      setup: (bus) => bus.on('buildCompleted', async () => writeFile(out('n.txt'), 'x')),
    }
    await build({ extensions: [restore] })
    await remove('other/n.txt')
    expect(await build(other)).toEqual([])
    expect(existsSync(out('n.txt'))).toBe(true)
  })

  it.each(['false', '[]', 'null'])('removes nothing when the list of another source folder is %s', async (damaged) => {
    const { build, remove, list } = await site(old)
    await build()
    const file = await list()
    await writeFile(file, (await readFile(file, 'utf8')).replace('"sources":{', `"sources":{"v1":${damaged},`))
    await removeOld(remove)
    expect(await build()).toEqual([])
  })

  it('renews the robots.txt that the other build wrote', async () => {
    const { build, out } = await site(two)
    await build()
    await build({ ...v1, hostname: 'https://example.org' })
    expect(await readFile(out('robots.txt'), 'utf8')).toContain('https://example.org/')
  })

  it('removes nothing of a list that does not name the source folder', async () => {
    const { build, remove, out, list } = await site(old)
    await build()
    const file = await list()
    const { sources } = JSON.parse(await readFile(file, 'utf8')) as { sources: Record<string, object> }
    await writeFile(file, JSON.stringify({ format: 1, files: sources.docs }))
    await removeOld(remove)
    expect(await build()).toEqual([])
    expect(existsSync(out('old/index.html'))).toBe(true)
  })
})
