import test from 'node:test'
import assert from 'node:assert/strict'
import { createInputDriver, keyboardPacket, mousePacket } from '../src/native/windows-input.mjs'

test('constructs correctly sized Windows keyboard and mouse input packets', () => {
  const key = keyboardPacket(65)
  assert.equal(key.length, 40)
  assert.equal(key.readUInt32LE(0), 1)
  assert.equal(key.readUInt16LE(8), 65)
  const mouse = mousePacket(0x0800, -120)
  assert.equal(mouse.readUInt32LE(0), 0)
  assert.equal(mouse.readInt32LE(16), -120)
})

test('driver converts coordinates, validates focus and sends click/type/key events', () => {
  const batches = []
  let point
  let foreground = 42n
  const api = {
    foreground: () => foreground,
    move: (x, y) => { point = { x, y }; return 1 },
    send: (count, buffer, size) => { batches.push({ count, buffer, size }); return count },
  }
  const driver = createInputDriver(api, 42n, (p) => ({ x: p.x + 10, y: p.y + 20 }))
  driver.move({ x: 5, y: 7 })
  assert.deepEqual(point, { x: 15, y: 27 })
  driver.click('left', 1)
  driver.key('CTRL+A')
  driver.type('A', new AbortController().signal)
  assert.equal(batches.length, 3)
  assert.equal(batches[0].count, 2)
  assert.equal(batches[1].count, 4)
  assert.equal(batches[2].count, 2)
  foreground = 99n
  assert.throws(() => driver.click(), /前台窗口已切换/)
})
