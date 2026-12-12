import { readFile } from 'node:fs/promises'
import type { LoadHook } from 'node:module'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

export const load: LoadHook = async (url, context, nextLoad) => {
  const file = url.replace(/[?#].*$/, '')
  if (!file.startsWith('file:') || !file.endsWith('.ts') || file.includes('/node_modules/')) {
    return nextLoad(url, context)
  }
  const source = await readFile(fileURLToPath(file), 'utf8')
  const result = ts.transpileModule(source, {
    fileName: fileURLToPath(file),
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  })
  return { format: 'module', source: result.outputText, shortCircuit: true }
}
