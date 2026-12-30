import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { esmEntry } from '../src/engine-files.js'

const scratch = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'cp-engine-files-')))

function write(root: string, files: Record<string, unknown>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content))
  }
}

describe('esmEntry', () => {
  it('finds the ES modules of a package that also ships CommonJS', () => {
    const root = scratch()
    write(root, {
      'node_modules/parse5/package.json': { name: 'parse5', type: 'module', exports: { import: './dist/index.js', require: './dist/cjs/index.js' } },
      'node_modules/parse5/dist/index.js': '',
      'node_modules/parse5/dist/cjs/index.js': '',
      'node_modules/parse5/dist/cjs/package.json': { type: 'commonjs' },
      'node_modules/entities/package.json': {
        name: 'entities',
        exports: { './decode': { import: { types: './dist/esm/decode.d.ts', default: './dist/esm/decode.js' }, require: { default: './dist/commonjs/decode.js' } } },
      },
      'node_modules/entities/dist/esm/decode.js': '',
      'node_modules/entities/dist/commonjs/decode.js': '',
    })
    const parse5 = esmEntry('parse5', join(root, 'index.js'))
    expect(parse5).toBe(join(root, 'node_modules/parse5/dist/index.js'))
    expect(esmEntry('entities/decode', parse5)).toBe(join(root, 'node_modules/entities/dist/esm/decode.js'))
  })

  it('finds the ES modules of a package that ships nothing else', () => {
    const root = scratch()
    write(root, {
      'node_modules/parse5/package.json': { name: 'parse5', type: 'module', exports: { '.': { default: './dist/index.js' } } },
      'node_modules/parse5/dist/index.js': '',
      'node_modules/entities/package.json': { name: 'entities', type: 'module', exports: { './decode': { types: './dist/decode.d.ts', default: './dist/decode.js' } } },
      'node_modules/entities/dist/decode.js': '',
    })
    const parse5 = esmEntry('parse5', join(root, 'index.js'))
    expect(parse5).toBe(join(root, 'node_modules/parse5/dist/index.js'))
    expect(esmEntry('entities/decode', parse5)).toBe(join(root, 'node_modules/entities/dist/decode.js'))
  })
})

describe('carveEngineDistPath', () => {
  // The engine is found from CarvePress, not next to the grammars: a site can hold another version there, and pnpm holds none.
  it('names the engine that CarvePress itself loads', () => {
    const root = scratch()
    const press = 'node_modules/@markup-carve/carve-press'
    write(root, {
      [`${press}/package.json`]: { name: '@markup-carve/carve-press', type: 'module' },
      [`${press}/node_modules/@markup-carve/carve/package.json`]: { name: '@markup-carve/carve', version: '2.0.0' },
      'node_modules/@markup-carve/carve/package.json': { name: '@markup-carve/carve', version: '1.0.0' },
      'node_modules/@markup-carve/carve-grammars/package.json': { name: '@markup-carve/carve-grammars' },
    })
    cpSync(resolve(import.meta.dirname, '../dist/engine-files.js'), join(root, press, 'dist/engine-files.js'))
    const url = pathToFileURL(join(root, press, 'dist/engine-files.js')).href
    const found = execFileSync(process.execPath, ['--input-type=module', '-e', `console.log((await import(${JSON.stringify(url)})).carveEngineDistPath)`], { encoding: 'utf8' })
    expect(found.trim()).toBe(join(root, press, 'node_modules/@markup-carve/carve/dist'))
  })
})
