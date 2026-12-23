import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { TaskDiagnostics } from '../src/agent/task-diagnostics.mjs'
import { TaskTelemetry } from '../src/agent/task-telemetry.mjs'
import { QwenTurn } from '../src/provider-broker/qwen.mjs'
import { parseDiagnostics, groupTurns, reportMarkdown } from '../tools/summarize-diagnostics.mjs'

test('verbose diagnostics join the safe turn IDs, keep event order and rotate locally', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-diag-'))
  const file = path.join(dir, 'diagnostics.jsonl')
  let tick = 0
  const diag = new TaskDiagnostics(file, {
    version: '0.5.16', runId: 'run-1', now: () => 1798000000000, mono: () => tick,
  })
  const turn = diag.beginTurn({ taskId: 'task-1', turnId: 'turn-1', model: 'qwen3.8-omni-flash-realtime', inherited: false })
  tick = 120
  turn.detail({ type: 'command_text', text: '点击保存' })
  turn.trace({ type: 'action', action: 'click', effect: 'changed' })
  tick = 250
  turn.detail({ type: 'completion', status: 'done', message: '完成了' })

  const rows = parseDiagnostics(fs.readFileSync(file, 'utf8')).events
  assert.equal(rows[0].type, 'run_start')
  assert.equal(rows[0].runId, 'run-1')
  const command = rows.find(e => e.type === 'command_text')
  const action = rows.find(e => e.kind === 'trace' && e.type === 'action')
  assert.equal(command.taskId, 'task-1')
  assert.equal(command.turnId, 'turn-1')
  assert.equal(command.commandSeq, 1)
  assert.equal(action.taskId, command.taskId)
  assert.equal(action.turnId, command.turnId)
  assert.equal(action.kind, 'trace')
  assert.equal(rows.at(-1).t, 250)
  assert.ok(rows.every((e, i) => i === 0 || e.seq === rows[i - 1].seq + 1))
  const commands = parseDiagnostics(fs.readFileSync(path.join(dir, 'commands.jsonl'), 'utf8')).events
  assert.equal(commands.length, 1)
  assert.equal(commands[0].type, 'user_command')
  assert.equal(commands[0].text, '点击保存')
  assert.equal(commands[0].taskId, 'task-1')
  assert.equal(commands[0].turnId, 'turn-1')
  assert.equal(commands[0].final, true)

  const small = new TaskDiagnostics(path.join(dir, 'small.jsonl'), {
    version: '0.5.16', maxBytes: 300, mono: () => tick,
  })
  const t = small.beginTurn({ taskId: 't2', turnId: 'turn-2', model: 'm' })
  for (let i = 0; i < 8; i++) t.detail({ type: 'pad', text: 'x'.repeat(120) })
  assert.equal(fs.existsSync(path.join(dir, 'small.jsonl.1')), true)
})

test('verbose diagnostics can share telemetry IDs and tolerate an unwritable path', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-diag-ids-'))
  const telemetry = new TaskTelemetry('', { version: '0.5.16' })
  const trace = telemetry.beginTurn('flash', false)
  assert.ok(trace.taskId && trace.turnId)
  assert.equal(trace.model, 'flash')
  const diag = new TaskDiagnostics('', { version: '0.5.16' })
  const turn = diag.beginTurn({ taskId: trace.taskId, turnId: trace.turnId, model: trace.model })
  assert.equal(turn.taskId, trace.taskId)
  assert.equal(turn.turnId, trace.turnId)
  assert.doesNotThrow(() => new TaskDiagnostics(dir, { version: '0.5.16' }).beginTurn().detail({ type: 'x' }))
})

class FakeSocket extends EventEmitter {
  sent = []
  constructor() { super() }
  send(data) { this.sent.push(JSON.parse(data)) }
  terminate() { this.emit('close') }
}

test('QwenTurn diagnostics record raw model calls and the local handling chain', async t => {
  const diagnostics = []
  const actions = []
  let frames = 0
  const turn = new QwenTurn('fake', {
    capture: async () => ({ image: 'frame' + ++frames, bounds: { width: 1920, height: 1080 } }),
    act: async action => { actions.push(action) },
    complete: () => {}, stop: () => {}, trace: () => {},
    diagnose: event => diagnostics.push(event),
  }, FakeSocket, { manual: true })
  t.after(() => turn.end())
  const event = (type, data = {}) => turn.receive(JSON.stringify({ type, ...data }))
  turn.audio(Buffer.alloc(3200, 1))
  turn.finish()
  await event('session.created')
  await event('session.updated')
  await event('input_audio_buffer.committed')

  const rawClick = '{"action":"click","x":300,"y":550,"target":"保存"}'
  await event('conversation.item.input_audio_transcription.completed', { transcript: '点击保存按钮' })
  await event('response.done', { response: { id: 'resp-1', status: 'completed', usage: { total_tokens: 12 },
    output: [{ type: 'function_call', name: 'desktop_action', call_id: 'call-1', arguments: rawClick }] } })

  assert.deepEqual(actions, [{ name: 'click', x: 300, y: 550, button: undefined, count: undefined, target: '保存' }])
  const raw = diagnostics.find(e => e.type === 'model_response')
  assert.equal(raw.responseSeq, 1)
  assert.equal(raw.rawResponse.id, 'resp-1')
  assert.equal(raw.calls[0].callId, 'call-1')
  assert.equal(raw.calls[0].arguments, rawClick)
  const command = diagnostics.find(e => e.type === 'command_text')
  assert.equal(command.text, '点击保存按钮')
  assert.equal(command.final, true)
  assert.equal(command.source, 'asr-final')
  const attempt = diagnostics.find(e => e.type === 'action_attempt')
  assert.equal(attempt.action.name, 'click')
  assert.equal(attempt.action.target, '保存')
  const evidence = diagnostics.find(e => e.type === 'action_evidence')
  assert.equal(evidence.action.name, 'click')
  assert.ok(evidence.task && evidence.ledger)
  const result = diagnostics.find(e => e.type === 'tool_result')
  assert.equal(result.callId, 'call-1')
  assert.equal(result.result.ok, true)

  // A second model action is invalid locally: the raw proposal and the
  // executor's rejection/reason must both be present for attribution.
  await event('input_audio_buffer.committed')
  const badClick = '{"action":"click","x":3000,"y":0}'
  await event('response.done', { response: { id: 'resp-2', status: 'completed',
    output: [{ type: 'function_call', name: 'desktop_action', call_id: 'call-2', arguments: badClick }] } })
  const badRaw = diagnostics.filter(e => e.type === 'model_response').at(-1)
  assert.equal(badRaw.calls[0].arguments, badClick)
  const correction = diagnostics.find(e => e.type === 'correction_decision' && e.code === 'INVALID_PARAMS')
  assert.ok(correction)
  assert.match(correction.reason, /参数无效/)
  const badResult = diagnostics.filter(e => e.type === 'tool_result').at(-1)
  assert.equal(badResult.callId, 'call-2')
  assert.equal(badResult.result.ok, false)
})

test('QwenTurn records a draft instruction on completion and still captures a late final transcript', async t => {
  const diagnostics = []
  let frames = 0
  const turn = new QwenTurn('fake', {
    capture: async () => ({ image: 'frame' + ++frames, bounds: { width: 1920, height: 1080 } }),
    trace: () => {}, diagnose: event => diagnostics.push(event),
    complete: () => {}, stop: () => {},
  }, FakeSocket, { manual: true })
  t.after(() => turn.end())
  const event = (type, data = {}) => turn.receive(JSON.stringify({ type, ...data }))
  turn.audio(Buffer.alloc(3200, 1))
  turn.finish()
  await event('session.created')
  await event('session.updated')
  await event('input_audio_buffer.committed')
  await event('conversation.item.input_audio_transcription.delta', { text: '你好' })
  await event('response.done', { response: { status: 'completed', output: [{ type: 'message', content: [{ text: '收到' }] }] } })
  let commands = diagnostics.filter(e => e.type === 'command_text')
  assert.equal(commands.at(-1).text, '你好')
  assert.equal(commands.at(-1).final, false)
  assert.equal(commands.at(-1).source, 'asr-draft')
  assert.ok(diagnostics.some(e => e.type === 'command_draft' && e.text === '你好'))

  await event('conversation.item.input_audio_transcription.completed', { transcript: '你好，请解释一下' })
  commands = diagnostics.filter(e => e.type === 'command_text')
  assert.equal(commands.at(-1).text, '你好，请解释一下')
  assert.equal(commands.at(-1).final, true)
  assert.equal(commands.at(-1).source, 'asr-final')
})

test('diagnostic report keeps command, model calls and local disposition together', () => {
  const events = [
    { kind: 'detail', type: 'turn_start', runId: 'r1', taskId: 't1', turnId: 'u1', commandSeq: 3, model: 'qwen3.8-omni-flash-realtime', version: '0.5.16', at: '2026-12-23T10:00:00Z', seq: 1, t: 0 },
    { kind: 'detail', type: 'command_text', runId: 'r1', taskId: 't1', turnId: 'u1', commandSeq: 3, model: 'm', at: '2026-12-23T10:00:01Z', seq: 2, t: 200, text: '把文件保存到桌面' },
    { kind: 'detail', type: 'model_response', runId: 'r1', taskId: 't1', turnId: 'u1', commandSeq: 3, model: 'm', at: '2026-12-23T10:00:02Z', seq: 3, t: 700, responseSeq: 1, status: 'completed', steps: 0, frameId: 1, text: '', calls: [{ callId: 'c1', name: 'desktop_action', arguments: '{"action":"click","x":10,"y":20,"target":"保存"}' }] },
    { kind: 'detail', type: 'route_decision', runId: 'r1', taskId: 't1', turnId: 'u1', commandSeq: 3, model: 'm', at: '2026-12-23T10:00:02Z', seq: 4, t: 710, responseSeq: 1, route: 'desktop_action' },
    { kind: 'detail', type: 'action_attempt', runId: 'r1', taskId: 't1', turnId: 'u1', commandSeq: 3, model: 'm', at: '2026-12-23T10:00:02Z', seq: 5, t: 720, responseSeq: 1, action: { name: 'click', x: 11, y: 22, target: '保存' } },
    { kind: 'detail', type: 'action_error', runId: 'r1', taskId: 't1', turnId: 'u1', commandSeq: 3, model: 'm', at: '2026-12-23T10:00:03Z', seq: 6, t: 800, responseSeq: 1, code: 'STALE_FRAME', detail: 'target moved' },
    { kind: 'detail', type: 'correction_decision', runId: 'r1', taskId: 't1', turnId: 'u1', commandSeq: 3, model: 'm', at: '2026-12-23T10:00:03Z', seq: 7, t: 810, responseSeq: 1, code: 'STALE_FRAME', reason: '窗口或目标区域已变化，旧操作未执行。' },
    { kind: 'detail', type: 'completion', runId: 'r1', taskId: 't1', turnId: 'u1', commandSeq: 3, model: 'm', at: '2026-12-23T10:00:04Z', seq: 8, t: 1200, responseSeq: 1, status: 'done', message: '完成' },
  ]
  const turns = groupTurns(events)
  assert.equal(turns.length, 1)
  const s = turns[0].summary
  assert.equal(s.command, '把文件保存到桌面')
  assert.equal(s.outcome.status, 'done')
  assert.equal(s.counts.toolCalls, 1)
  assert.equal(s.counts.corrections, 1)
  const report = reportMarkdown(turns, ['diagnostics.jsonl'], { full: false })
  assert.match(report, /把文件保存到桌面/)
  assert.match(report, /desktop_action/)
  assert.match(report, /STALE_FRAME/)
  assert.match(report, /纠正/)
  const full = reportMarkdown(turns, ['diagnostics.jsonl'], { full: true })
  assert.match(full, /窗口或目标区域已变化/)
  assert.match(full, /target moved/)
})
