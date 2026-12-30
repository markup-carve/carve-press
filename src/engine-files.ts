import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

const require = createRequire(import.meta.url)

/** `dist/` of the engine this package renders with, wherever the package manager put it. */
export const carveEngineDistPath = resolve(dirname(require.resolve('@markup-carve/carve/package.json')), 'dist')

type ExportTarget = string | { [condition: string]: ExportTarget } | null

interface Manifest {
  name?: string
  exports?: { [subpath: string]: ExportTarget }
}

/** The package that holds `file`. A nested package.json without its name only sets the module type. */
function packageOf(file: string, name: string): { dir: string; manifest: Manifest } | undefined {
  for (let dir = dirname(file); dirname(dir) !== dir; dir = dirname(dir)) {
    const path = resolve(dir, 'package.json')
    if (!existsSync(path)) continue
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as Manifest
    if (manifest.name === name) return { dir, manifest }
  }
  return undefined
}

function esmTarget(target: ExportTarget | undefined): string | undefined {
  if (typeof target === 'string') return target
  if (target === undefined || target === null) return undefined
  return esmTarget(target.import ?? target.default)
}

/**
 * The ES module that `import` of `specifier` loads from the file `from`.
 * `require.resolve` can name the CommonJS copy, which a browser cannot run.
 */
export function esmEntry(specifier: string, from: string): string {
  const resolved = createRequire(from).resolve(specifier)
  const [name = specifier, ...subpath] = specifier.split('/')
  const found = packageOf(resolved, name)
  if (found === undefined) return resolved
  const { exports } = found.manifest
  // `{ "import": ..., "require": ... }` without subpaths is short for the entry ".".
  const entry = subpath.length === 0 ? (exports?.['.'] ?? exports) : exports?.[`./${subpath.join('/')}`]
  const target = esmTarget(entry)
  return target === undefined ? resolved : resolve(found.dir, target)
}
