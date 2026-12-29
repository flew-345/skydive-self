// Static checks for the desktop runtime. They run at build time, never on the input path.
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(import.meta.dirname,'../src')
const files = fs.readdirSync(root,{recursive:true})
  .filter(file => file.endsWith('.mjs')).map(file => file.split(path.sep).join('/'))
// tsconfig checks typed contracts. Also resolve JS names in the runtime so
// missing imports on rare reconnect/error paths fail before any real session.
const program = ts.createProgram(files.map(file=>path.join(root,file)), {
  allowJs:true, checkJs:true, noEmit:true, skipLibCheck:true,
  module:ts.ModuleKind.NodeNext, target:ts.ScriptTarget.ES2022
})
const bindingErrors = new Set([2304,2305,2307,2440,2448,2451,2552,2663,2724,18004])
const imports = new Map()
const ports = new Set(['hooks.act', 'hooks.launch'])
const authority = 'agent/decision-authority.mjs'
const permitted = {
  agent: ['agent'],
  vision: ['agent','vision','native'],
  'provider-broker': ['agent','provider-broker'],
  turn: ['agent','vision','provider-broker','turn']
}

for (const name of files) {
  const file = program.getSourceFile(path.join(root,name))
  assert.ok(file,'Missing runtime file '+name)
  // The renderer's global sky bridge is supplied by Electron preload.
  if (!name.startsWith('ui/')) {
    for (const error of program.getSemanticDiagnostics(file)) {
      if (!bindingErrors.has(error.code)) continue
      const {line} = file.getLineAndCharacterOfPosition(error.start)
      assert.fail(name+':'+(line+1)+' '+ts.flattenDiagnosticMessageText(error.messageText,' '))
    }
  }
  const edges = new Set()
  imports.set(name, edges)
  const layer = name.split('/')[0]
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const spec = node.moduleSpecifier.text
      if (permitted[layer]) assert.notEqual(spec, 'electron', name+' must not import Electron')
      if (spec.startsWith('.')) {
        const target = path.posix.join(path.posix.dirname(name),spec)
        edges.add(target)
        if (permitted[layer] && name !== 'provider-broker/qwen.mjs') {
          assert.ok(permitted[layer].includes(target.split('/')[0]), name+' cannot import '+target)
        }
      }
    }
    if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'hooks') {
      const port = 'hooks.' + node.name.text
      if (port === 'hooks.act' || port === 'hooks.launch') {
        assert.equal(name, authority, name+' bypasses action ownership via '+port)
        ports.delete(port)
      }
    }
    ts.forEachChild(node,visit)
  }
  visit(file)
}
assert.equal(ports.size,0,'Missing authority port: '+[...ports].join(', '))

const visited = new Set()
function walk(name, stack = []) {
  if (visited.has(name)) return
  assert.ok(imports.has(name),'Missing runtime import '+name+' from '+stack.at(-1))
  assert.ok(!stack.includes(name),'Module cycle: '+[...stack,name].join(' -> '))
  for (const target of imports.get(name)) walk(target,[...stack,name])
  visited.add(name)
}
for (const name of files) walk(name)
console.log('Checked '+files.length+' runtime modules, layer boundaries and direct action hooks.')
