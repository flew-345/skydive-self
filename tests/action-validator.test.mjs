import test from 'node:test'
import assert from 'node:assert/strict'
import { validateAction } from '../src/agent/action-validator.mjs'

test('validates a bounded click and rejects stale frame actions', () => {
  assert.equal(validateAction({ name: 'click', x: 500, y: 400 }, { width: 1280, height: 720 }).ok, true)
  assert.deepEqual(validateAction({ name: 'click', x: 500, y: 400 }, { width: 1280, height: 720, observationId: 'old', currentObservationId: 'new' }), { ok: false, reason: 'Stale observation' })
  assert.equal(validateAction({ name: 'click', x: 1001, y: 2 }, { width: 1, height: 1 }).ok, false)
})

test('limits keys, text and unknown actions', () => {
  assert.equal(validateAction({ name: 'key', key: 'ENTER' }, { width: 1, height: 1 }).ok, true)
  for (const key of ['CTRL+C', 'CTRL+V', 'CTRL+A', 'CTRL+Z', 'CTRL+S', 'CTRL+F', 'TAB', 'SHIFT+TAB', 'PAGEUP', 'PAGEDOWN', 'CTRL+HOME']) {
    assert.equal(validateAction({ name: 'key', key }, { width: 1, height: 1 }).ok, true, key)
  }
  assert.equal(validateAction({ name: 'key', key: 'ctrl + c' }, { width: 1, height: 1 }).action.key, 'CTRL+C')
  assert.equal(validateAction({ name: 'key', key: 'ESC' }, { width: 1, height: 1 }).ok, false)
  assert.equal(validateAction({ name: 'key', key: 'CTRL+W' }, { width: 1, height: 1 }).ok, false)
  assert.equal(validateAction({ name: 'key', key: 'WIN+R' }, { width: 1, height: 1 }).ok, false)
  assert.equal(validateAction({ name: 'type', text: 'x'.repeat(4001) }, { width: 1, height: 1 }).ok, false)
  assert.equal(validateAction({ name: 'shell', command: 'whoami' }, { width: 1, height: 1 }).ok, false)
})

test('accepts an optional short click target label and rejects oversized labels', () => {
  assert.equal(validateAction({ name: 'click', x: 20, y: 30, target: '保存' }, { width: 800, height: 400 }).ok, true)
  assert.equal(validateAction({ name: 'click', x: 20, y: 30, target: 'x'.repeat(121) }, { width: 800, height: 400 }).ok, false)
  assert.equal(validateAction({ name: 'click', x: 20, y: 30, target: 7 }, { width: 800, height: 400 }).ok, false)
})

test('empty typing and stationary scroll fail without rejecting deliberate spaces', () => {
  const bounds = {width:100,height:100}
  assert.equal(validateAction({name:'type',text:''},bounds).ok,false)
  assert.equal(validateAction({name:'type',text:' '},bounds).ok,true)
  assert.equal(validateAction({name:'scroll',dx:0,dy:0},bounds).ok,false)
})
