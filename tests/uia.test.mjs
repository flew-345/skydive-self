import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeControlLabel, pickControl, pickNearestControl, UiaBridge } from '../src/native/uia.mjs'

test('normalizes accessible labels across case, width and punctuation', () => {
  assert.equal(normalizeControlLabel('  Save  note！'), 'savenote')
  assert.equal(normalizeControlLabel('保存 (S)'), '保存s')
})

test('prefers an interactive control when the same label exists on a container and a button', () => {
  const nodes = [
    { name: 'Save note', type: 'Pane', x: 100, y: 100, w: 220, h: 90, enabled: true },
    { name: 'Save note', type: 'Button', x: 110, y: 110, w: 90, h: 40, enabled: true },
    { name: 'Cancel', type: 'Button', x: 320, y: 110, w: 90, h: 40, enabled: true },
  ]
  assert.equal(pickControl(nodes, 'Save note', { x: 190, y: 130 }), nodes[1])
})

test('picks the nearest duplicate and rejects weak or disabled matches', () => {
  const nodes = [
    { name: 'Read review', type: 'Hyperlink', x: 50, y: 300, w: 100, h: 30, enabled: true },
    { name: 'Read review', type: 'Hyperlink', x: 50, y: 520, w: 100, h: 30, enabled: true },
    { name: 'Read review', type: 'Hyperlink', x: 50, y: 700, w: 100, h: 30, enabled: false },
  ]
  assert.equal(pickControl(nodes, 'Read review', { x: 60, y: 525 }), nodes[1])
  assert.equal(pickControl([{ name: 'Read review', type: 'Hyperlink', x: 0, y: 0, w: 50, h: 20, enabled: false }], 'Read review', { x: 0, y: 0 }), null)
  assert.equal(pickControl(nodes, 'Something else', { x: 100, y: 100 }), null)
})

test('accepts a label prefix on the target control only', () => {
  const node = { name: 'Save note button', type: 'Button', x: 0, y: 0, w: 100, h: 40, enabled: true }
  assert.equal(pickControl([node], 'Save note', { x: 10, y: 10 }), node)
  assert.equal(pickControl([node], 'Save', { x: 10, y: 10 }), node)
  assert.equal(pickControl([node], 'note', { x: 10, y: 10 }), null)
})

test('prefetch caches a snapshot for the same foreground window only', async () => {
  const bridge = new UiaBridge({ scriptPath: 'unused' })
  let calls = 0
  bridge.request = async payload => {
    calls++
    return { id: payload.id, ok: true, nodes: [{ name: '保存', type: 'Button', x: 10, y: 20, w: 80, h: 30, enabled: true }] }
  }
  await bridge.prefetch(42)
  const same = await bridge.snapshot(42)
  assert.equal(calls, 1)
  assert.equal(same.nodes[0].name, '保存')
  await bridge.snapshot(43)
  assert.equal(calls, 2)
  bridge.close()
})

test('nearest-control fallback snaps a small miss to a compact button but ignores text editors', () => {
  const button = { name: '关闭', type: 'Button', x: 100, y: 100, w: 30, h: 30, enabled: true }
  const editor = { name: '正文', type: 'Edit', x: 0, y: 0, w: 600, h: 400, enabled: true }
  assert.equal(pickNearestControl([editor, button], { x: 140, y: 115 }, 32), button)
  assert.equal(pickNearestControl([editor], { x: 100, y: 100 }, 32), null)
  assert.equal(pickNearestControl([button], { x: 200, y: 200 }, 32), null)
})
