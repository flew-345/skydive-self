import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = path.resolve('src')
const extensions = new Set(['.mjs', '.cjs', '.js'])
const files = []
function visit(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) visit(absolute)
    else if (extensions.has(path.extname(entry.name))) files.push(absolute)
  }
}
visit(root)
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout)
    process.exit(result.status || 1)
  }
}
process.stdout.write(`Syntax checked ${files.length} runtime files.\n`)
