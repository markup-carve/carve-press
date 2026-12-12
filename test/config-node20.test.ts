import { execFile } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'

const execFileAsync = promisify(execFile)
const cli = resolve(import.meta.dirname, '../dist/cli.js')

describe('TypeScript configs on supported Node versions', () => {
  it.each(['commonjs', 'module'])('loads a split config in a %s project', async (type) => {
    const root = await mkdtemp(resolve(tmpdir(), 'cp-ts-config-'))
    await writeFile(resolve(root, 'package.json'), JSON.stringify({ type }))
    await writeFile(resolve(root, 'index.crv'), '= Start\n')
    await writeFile(resolve(root, 'site-title.ts'), "export const title: string = 'Split Config'\n")
    await writeFile(
      resolve(root, 'carve-press.config.ts'),
      "import { title } from './site-title.ts'\nexport default { title, srcDir: '.' }\n",
    )

    const { stdout } = await execFileAsync(process.execPath, [cli, 'build'], { cwd: root })
    expect(stdout).toMatch(/built 1 page\(s\)/)
  })
})
