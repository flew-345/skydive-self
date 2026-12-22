import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { TaskTelemetry } from '../src/agent/task-telemetry.mjs'

test('local report counts each completed turn once and omits private details', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-report-'))
  const file = path.join(dir,'trace.jsonl')
  const log = new TaskTelemetry(file,{version:'0.5.13'})
  const trace = log.beginTurn('qwen3.8-omni-flash-realtime',false)
  trace({type:'correction',code:'LABEL_CONFLICT',detail:'private'})
  trace({type:'complete',status:'done'})
  trace({type:'end',phase:'ready',code:'USER_CANCEL'})
  const out = execFileSync(process.execPath,['tools/summarize-trace.mjs',file],{encoding:'utf8'})
  assert.doesNotMatch(out,/private|USER_CANCEL/)
  assert.deepEqual(JSON.parse(out).corrections,{LABEL_CONFLICT:1})
  assert.deepEqual(JSON.parse(out).turnOutcomes,{done:1})
})

test('resumed speech has its own turn ID and late events keep the original task ID', () => {
  const log = new TaskTelemetry('', {version:'test'})
  const rows = []
  log.record = e => rows.push(e)
  const trace = log.beginTurn('flash',false)
  log.beginTurn('flash',true)
  log.beginTurn('flash',false)
  trace({type:'end'})
  assert.equal(rows[0].taskId,rows[1].taskId)
  assert.notEqual(rows[0].turnId,rows[1].turnId)
  assert.notEqual(rows[1].taskId,rows[2].taskId)
  assert.equal(rows[0].turnId,rows[3].turnId)
  assert.equal(rows[3].version,'test')
})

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
