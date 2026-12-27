import { execFile } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const cli = resolve(import.meta.dirname, '../dist/cli.js')

it('carve-press routes lists rewritten routes', async () => {
  const root = await mkdtemp(resolve(tmpdir(), 'cp-cli-'))
  await writeFile(
    resolve(root, 'carve-press.config.mjs'),
    "export default { title: 'T', srcDir: '.', rewrites: { 'comparison.crv': '/compare' } }\n",
  )
  await writeFile(resolve(root, 'comparison.crv'), '# Compare\n')
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'routes', '--root', root])
  expect(stdout).toMatch(/^\/compare +comparison\.crv$/m)
})
