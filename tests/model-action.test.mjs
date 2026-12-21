import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeModelAction } from '../src/agent/model-action.mjs'
import { validateAction } from '../src/agent/action-validator.mjs'

test('normalizes model tools to a narrow local action schema', () => {
  const normalized = normalizeModelAction({ action: 'click', x: 250, y: 300, button: 'left' })
  assert.equal(normalized.ok, true)
  assert.equal(validateAction(normalized.action, { width: 800, height: 400 }).ok, true)
  assert.equal(normalizeModelAction({ action: 'shell', command: 'calc.exe' }).ok, false)
  assert.equal(normalizeModelAction({ action: 'click', x: 100, y: 100, command: 'delete' }).ok, false)
  assert.equal(normalizeModelAction({ action: 'click', x: 100, y: 100, target: 'Save note' }).action.target, 'Save note')
})

test('mouse actions accept paired coordinates and reject legacy shortcuts', () => {
  const bounds = { width: 1440, height: 900 }
  for (const action of ['open_explorer', 'close_tab']) assert.equal(normalizeModelAction({action}).ok, false)
  for (const key of ['CTRL+W', 'Command+E', 'WIN+E']) assert.equal(validateAction({name:'key',key},bounds).ok,false)
  assert.equal(validateAction(normalizeModelAction({action:'key',key:'ctrl + c'}).action,bounds).ok,true)
  assert.equal(normalizeModelAction({action:'key',key:'ctrl + c'}).action.key,'CTRL+C')
  for (const raw of [{action:'scroll', x:50, y:75, dy:300}, {action:'drag',x:0,y:500,toX:800,toY:1000}]) {
    assert.ok(validateAction(normalizeModelAction(raw).action,bounds).ok)
    assert.equal(validateAction(normalizeModelAction({...raw,x:1001}).action,bounds).ok,false)
  }
  const {action} = normalizeModelAction({action:'click', x:[193,37]})
  assert.ok(validateAction(action,bounds).ok)
  assert.deepEqual([action.x,action.y],[193,37])
  for (const raw of [{action:'click',x:[193,37],y:5},{action:'move',x:[1,1600]},
    {action:'key',key:'Command+D'},{action:'key',key:'Win+R'},{action:'key',key:'Ctrl + Alt + Delete'}]) {
    assert.equal(validateAction(normalizeModelAction(raw).action,bounds).ok,false)
  }
  assert.equal(normalizeModelAction({action:'open_explorer',command:'ignored'}).ok,false)
})

test('rejects coordinates outside the selected test surface', () => {
  assert.equal(validateAction({ name: 'click', x: 1001, y: 200 }, { width: 800, height: 400 }).ok, false)
  assert.equal(validateAction({ name: 'click', x: 20, y: 30, hwnd: 'other-window' }, { width: 800, height: 400 }).ok, false)
})
