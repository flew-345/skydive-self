import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as tick } from 'node:timers/promises'
import { QwenTurn } from '../src/provider-broker/qwen.mjs'

class AutoSocket extends EventEmitter {
  sent = []
  constructor(url) {
    super()
    assert.equal(url, 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3.5-omni-plus-realtime')
  }
  send(data) {
    const event = JSON.parse(data)
    this.sent.push(event)
    // Simulate Qwen's session.updated acknowledgement for session.update.
    if (event.type === 'session.update') {
      setImmediate(() => this.emit('message', JSON.stringify({ type: 'session.updated', session: event.session })))
    }
  }
  terminate() { this.emit('close') }
}

const frame = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, foreground: 123, time: Date.now(), image: 'AAAA' }
const nextFrame = { ...frame, image: 'BBBB', time: Date.now() + 1 }

function setup(t) {
  const state = { actions: [], captures: 0, completed: [], stopped: [], prepared: [], transcript: [] }
  const hooks = {
    capture: async () => { state.captures++; return nextFrame },
    act: async action => { state.actions.push(action) },
    committed: () => { state.committed = (state.committed || 0) + 1 },
    complete: message => state.completed.push(message),
    stop: message => state.stopped.push(message),
    prepare: text => state.prepared.push(text),
    transcript: text => state.transcript.push(text),
  }
  const turn = new QwenTurn('fake', hooks, AutoSocket, { localEndpoint: true, request:async()=>assert.fail('Unexpected desktop request') })
  t.after(() => turn.end())
  const event = (type, data = {}) => turn.receive(JSON.stringify({ type, ...data }))
  async function ready() {
    await event('session.created')
    for (let i = 0; i < 20 && turn.phase !== 'listening'; i++) await tick()
    assert.equal(turn.phase, 'listening')
  }
  return { turn, event, ready, state }
}


test('local speech boundaries send only audio and a single commit to Qwen', async t => {
  const { turn, ready, state } = setup(t)
  await ready()
  const {sent}=turn.socket
  const {session}=sent[0]
  assert.equal(session.turn_detection,null)
  assert.equal(session.input_audio_transcription.model, 'qwen3-asr-flash-realtime')
  assert.equal(session.tools,undefined)
  turn.image(frame)
  turn.audio(Buffer.alloc(3200, 1))
  turn.image(nextFrame)
  assert.equal(sent.filter(e=>e.type==='input_audio_buffer.commit').length,0)
  turn.finish()
  await tick()
  assert.equal(sent.filter(e=>e.type==='input_audio_buffer.commit').length,1)
  assert.ok(sent.some(e=>e.type==='input_audio_buffer.append'))
  assert.ok(!sent.some(e=>e.type==='input_image_buffer.append'||e.type==='response.create'))
  assert.deepEqual(state.actions,[])
})
