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
  const turn = new QwenTurn('fake', hooks, AutoSocket)
  t.after(() => turn.end())
  const event = (type, data = {}) => turn.receive(JSON.stringify({ type, ...data }))
  async function ready() {
    await event('session.created')
    for (let i = 0; i < 20 && turn.phase !== 'listening'; i++) await tick()
    assert.equal(turn.phase, 'listening')
  }
  return { turn, event, ready, state }
}

test('a missed VAD onset expires after local quiet without replaying audio or dispatching input', async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {turn,ready,state}=setup(t)
  await ready()
  turn.audio(Buffer.alloc(3200))
  turn.finish()
  t.mock.timers.tick(4001)
  assert.equal(turn.phase,'closed')
  assert.match(state.stopped[0],/未检测到/)
  assert.equal(state.actions.length,0)
  assert.equal(turn.socket.sent.filter(e=>e.type==='input_audio_buffer.append').length,1)
})

test('late speech detection cancels the local no-speech deadline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {turn,ready,event}=setup(t)
  await ready()
  turn.finish()
  await event('input_audio_buffer.speech_started')
  t.mock.timers.tick(5000)
  assert.equal(turn.phase,'listening')
})

test('semantic VAD starts the turn, queues images until audio, and auto-replies without response.create', async t => {
  const { turn, event, ready, state } = setup(t)
  await ready()
  const update = turn.socket.sent[0]
  assert.equal(update.type, 'session.update')
  assert.equal(update.session.turn_detection.type, 'semantic_vad')
  turn.image(frame)
  assert.ok(!turn.socket.sent.some(e => e.type === 'input_image_buffer.append'))
  turn.audio(Buffer.alloc(3200, 1))
  assert.deepEqual(turn.socket.sent.slice(-2).map(e => e.type), ['input_audio_buffer.append', 'input_image_buffer.append'])
  await event('input_audio_buffer.committed')
  assert.equal(turn.phase, 'reply')
  assert.equal(state.committed, 1)
  assert.equal(turn.socket.sent.filter(e => e.type === 'response.create').length, 0)
  await event('response.done', { response: { status: 'completed', output: [{ type: 'message', content: [{ text: '好的' }] }] } })
  assert.equal(turn.phase, 'ready')
  assert.deepEqual(state.completed, ['好的'])
})

test('a VAD tool call switches to manual for a fresh-screenshot follow-up and reconnects VAD for the next utterance', async t => {
  const { turn, event, ready, state } = setup(t)
  await ready()
  turn.image(frame)
  turn.audio(Buffer.alloc(3200, 1))
  await event('input_audio_buffer.committed')
  const tool = { type: 'function_call', name: 'desktop_action', call_id: 'c1', arguments: '{"action":"click","x":300,"y":550}' }
  await event('response.done', { response: { status: 'completed', output: [tool] } })
  assert.equal(turn.vadEnabled, false)
  assert.equal(state.actions.length, 1)
  assert.equal(state.actions[0].name, 'click')
  assert.equal(state.captures, 1)
  assert.ok(turn.socket.sent.some(e => e.type === 'input_audio_buffer.clear'))
  const manualUpdate = turn.socket.sent.filter(e => e.type === 'session.update').at(-1)
  assert.equal(manualUpdate.session.turn_detection, null)
  assert.deepEqual(turn.socket.sent.slice(-3).map(e => e.type), ['input_audio_buffer.append', 'input_image_buffer.append', 'input_audio_buffer.commit'])
  await event('input_audio_buffer.committed')
  assert.equal(turn.socket.sent.at(-1).type, 'response.create')
  await event('response.done', { response: { status: 'completed', output: [{ type: 'message', content: [{ text: '已点击' }] }] } })
  assert.equal(turn.vadEnabled, false)
  assert.equal(state.completed.at(-1), '已点击')
  assert.equal(turn.phase, 'ready')
  assert.equal(turn.socket.sent.filter(e => e.type === 'response.create').length, 1)
  const oldSocket = turn.socket
  turn.resume()
  assert.notEqual(turn.socket, oldSocket)
  await turn.receive(JSON.stringify({ type: 'session.created' }))
  await turn.receive(JSON.stringify({ type: 'session.updated' }))
  assert.equal(turn.socket.sent[0].session.turn_detection.type, 'semantic_vad')
  assert.equal(turn.vadEnabled, true)
})

test('partial and final transcription only warm preparation hooks and are never sent to the model as text', async t => {
  const { turn, event, ready, state } = setup(t)
  await ready()
  await event('conversation.item.input_audio_transcription.delta', { text: '请点', stash: '击' })
  await event('conversation.item.input_audio_transcription.completed', { transcript: '请点击保存。' })
  assert.deepEqual(state.prepared, ['请点击', '请点击保存。'])
  assert.ok(!JSON.stringify(turn.socket.sent).includes('请点击保存'))
})

test('speech frame dedup retains frame freshness, new foreground and new turns',async t=>{
  const {turn,event,ready}=setup(t)
  await ready()
  const images=()=>turn.socket.sent.filter(e=>e.type==='input_image_buffer.append').length
  turn.image(frame)
  turn.audio(Buffer.alloc(3200))
  turn.image({...frame,time:frame.time+123})
  assert.equal(images(),1)
  assert.equal(turn.frame.time,frame.time+123)
  turn.image({...frame,foreground:456})
  assert.equal(images(),2)
  turn.image(nextFrame)
  assert.equal(images(),3)
  await event('input_audio_buffer.committed')
  await event('response.done',{response:{output:[{type:'message',content:[{text:'你好'}]}]}})
  turn.resume()
  turn.audio(Buffer.alloc(3200))
  turn.image(nextFrame)
  assert.equal(images(),4)
})

test('full realtime queue rotates at a tool boundary, ignores retired socket, and resumes with a fresh screen',async t=>{
  const {turn,event,ready,state}=setup(t)
  await ready()
  let seq=0
  turn.hooks.capture=async()=>({...nextFrame,image:'image'+ ++seq})
  const old=turn.socket
  turn.image(frame)
  turn.audio(Buffer.alloc(3200))
  await event('conversation.item.input_audio_transcription.completed',{transcript:'填写表单并预览'})
  turn.ledger.updatePlan({ goal: '整理后预览', steps: ['检查人数','确认行程'], done:[0] })
  const act=async i=>{
    await event('input_audio_buffer.committed')
    await event('response.done',{response:{output:[{
      type:'function_call',name:'desktop_action',call_id:String(i),
      arguments:JSON.stringify({action:'type',text:'privateText'+i})
    }]}})
  }
  for(let i=0;i<8;i++)await act(i)
  assert.notEqual(old,turn.socket)
  assert.equal(turn.phase,'connecting')
  old.emit('error',Error('retired'))
  old.emit('message',JSON.stringify({type:'error'}))
  await event('session.created')
  for(let i=0;i<10 && turn.phase!=='committing';i++)await tick()
  const sent=turn.socket.sent
  assert.equal(sent[0].session.turn_detection,null)
  assert.ok(JSON.stringify(sent).includes('填写表单并预览'))
  const text = sent.find(e => e.item?.role === 'user').item.content[0].text
  assert.match(text, /确认行程/)
  assert.match(text, /"id":0,"text":"检查人数","status":"done"/)
  turn.ledger.updatePlan({ done:[0,1] })
  assert.ok(!JSON.stringify(sent).includes('privateText'))
  assert.equal(sent.at(-2).image,'image9')
  assert.equal(turn.phase,'committing')
  assert.equal(state.actions.length,8)
  await act(8)
  assert.equal(state.actions.length,9)
  await event('input_audio_buffer.committed')
  await event('response.done',{response:{output:[{type:'message',content:[{text:'已处理'}]}]}})
  assert.equal(turn.phase,'ready')
  assert.equal(turn.vadEnabled,false)
  assert.equal(state.stopped.length,0)
})

test('missing final transcript cannot initiate a new task when the session is full',async t=>{
  const {turn,event,ready,state}=setup(t)
  await ready()
  turn.image(frame)
  turn.audio(Buffer.alloc(3200))
  turn.turnCount=7
  await event('input_audio_buffer.committed')
  await event('response.done',{response:{output:[{
    type:'function_call',name:'desktop_action',call_id:'a',arguments:'{"action":"click","x":90,"y":100}'
  }]}})
  assert.equal(turn.phase,'closed')
  assert.equal(state.actions.length,1)
  assert.match(state.stopped[0],/语音目标/)
})
