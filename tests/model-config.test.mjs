import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MODEL_FLASH, MODEL_PLUS, normalizeModel, normalizeWorkspace, resolveQwenConfig, defaultSettingsSelection,
} from '../src/agent/model-config.mjs'

test('workspace IDs are trimmed and accept default or child workspace forms', () => {
  assert.equal(normalizeWorkspace('  llm-demo123456  '), 'llm-demo123456')
  assert.equal(normalizeWorkspace('ws-demo-123'), 'ws-demo-123')
  for (const value of ['', '   ', 'ab', '-leading', 'two words', 'ws_under_score', 'x'.repeat(66), null, undefined])
    assert.equal(normalizeWorkspace(value), '')
})

test('new installs start on Flash while legacy key-only installs keep Plus', () => {
  assert.equal(defaultSettingsSelection({ hasKey: false }), MODEL_FLASH)
  assert.equal(defaultSettingsSelection({ hasKey: true }), MODEL_PLUS)
  assert.equal(defaultSettingsSelection({ hasKey: true, storedWorkspace: 'ws-demo-123' }), MODEL_FLASH)
  assert.equal(defaultSettingsSelection({ storedModel: MODEL_PLUS, storedWorkspace: 'ws-demo-123' }), MODEL_PLUS)
  assert.equal(normalizeModel(MODEL_FLASH), MODEL_FLASH)
  assert.equal(normalizeModel('custom-model'), '')
})

test('Flash requires its own workspace while explicit Plus uses the legacy endpoint', () => {
  assert.deepEqual(resolveQwenConfig({ storedModel: MODEL_FLASH, storedWorkspace: 'ws-demo-123' }),
    { model: MODEL_FLASH, workspaceId: 'ws-demo-123' })
  assert.deepEqual(resolveQwenConfig({ storedModel: MODEL_FLASH, storedWorkspace: '' }),
    { model: MODEL_PLUS, workspaceId: '' })
  assert.deepEqual(resolveQwenConfig({ storedModel: MODEL_PLUS, storedWorkspace: 'ws-demo-123' }),
    { model: MODEL_PLUS, workspaceId: '' })
})

test('existing workspace-only installs remain Flash and environment overrides still win', () => {
  assert.deepEqual(resolveQwenConfig({ storedWorkspace: 'llm-demo123456' }),
    { model: MODEL_FLASH, workspaceId: 'llm-demo123456' })
  assert.deepEqual(resolveQwenConfig({ storedWorkspace: 'llm-demo123456', envModel: MODEL_PLUS }),
    { model: MODEL_PLUS, workspaceId: '' })
  assert.deepEqual(resolveQwenConfig({
    storedModel: MODEL_FLASH, storedWorkspace: 'llm-old', envWorkspace: ' ws-new-123 ',
  }), { model: MODEL_FLASH, workspaceId: 'ws-new-123' })
  assert.deepEqual(resolveQwenConfig({
    storedModel: 'custom-realtime', storedWorkspace: 'ws-demo-123',
  }), { model: 'custom-realtime', workspaceId: 'ws-demo-123' })
})

import {validateSettings,writeSettings} from '../src/main/settings.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
test('workspace is required for Flash, keys cannot enter plaintext settings',()=>{
 const form={key:'',model:MODEL_FLASH,workspace:'ws-demo'}
 assert.equal(validateSettings(form,false).error,'key')
 assert.equal(validateSettings({...form,workspace:''},true).error,'required')
 for(const workspace of ['sk-test123456','https://ws-test','ws x'])
   assert.equal(validateSettings({...form,workspace},true).error,'workspace')
 assert.equal(validateSettings({...form,model:MODEL_PLUS,workspace:''},true).model,MODEL_PLUS)
 assert.equal(validateSettings({...form,model:'unknown'},true).error,'invalid')
})
test('switching models preserves saved encrypted bytes and workspace, failed staging leaves old values intact',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'precision-settings-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const get=name=>fs.readFileSync(path.join(dir,'qwen.'+name),'utf8')
 const cfg=validateSettings({key:'sk-dummy-example',model:MODEL_FLASH,workspace:' ws-demo '},false)
 writeSettings(dir,cfg,Buffer.from('ciphertext'))
 assert.equal(get('workspace'),'ws-demo')
 assert.equal(get('model'),MODEL_FLASH)
 writeSettings(dir,{...cfg,model:MODEL_PLUS,key:''})
 assert.equal(get('key'),'ciphertext')
 assert.equal(get('workspace'),'ws-demo')
 assert.equal(get('model'),MODEL_PLUS)
 fs.writeFileSync(path.join(dir,'qwen.workspace.new'),'blocked')
 assert.throws(()=>writeSettings(dir,{...cfg,workspace:'ws-new'}))
 assert.equal(get('model'),MODEL_PLUS)
 assert.equal(get('workspace'),'ws-demo')
})
