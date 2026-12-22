import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TaskTelemetry } from '../src/agent/task-telemetry.mjs'

test('telemetry writes local JSONL events, adds prior context to errors and rotates at its size cap', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-trace-'))
  const file = path.join(dir, 'trace.jsonl')
  const log = new TaskTelemetry(file, { maxBytes: 1000 })
  log.record({ type: 'turn_start', model: 'qwen3.8-omni-flash-realtime' })
  log.record({ type: 'action', step: 1, action: 'click', effect: 'changed' })
  log.record({ type: 'complete', status: 'done', steps: 2 })
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
  assert.equal(lines.length, 3)
  assert.equal(JSON.parse(lines.at(-1)).context.some(x => x.type === 'action'), true)
  const rotatedFile = path.join(dir, 'trace-small.jsonl')
  const rotated = new TaskTelemetry(rotatedFile, { maxBytes: 120 })
  rotated.record({ type: 'turn_start', model: 'qwen3.8-omni-flash-realtime' })
  rotated.record({ type: 'action', step: 1, action: 'click', effect: 'changed' })
  rotated.record({ type: 'end', code: 'TEST' })
  assert.equal(fs.existsSync(rotatedFile + '.1'), true)
})
