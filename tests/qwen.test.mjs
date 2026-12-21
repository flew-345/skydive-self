import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as tick } from 'node:timers/promises'
import { QwenTurn } from '../src/provider-broker/qwen.mjs'

class FakeSocket extends EventEmitter {
  sent = []
  constructor(url) {
    super()
    assert.equal(url, 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3.5-omni-plus-realtime')
  }
  send(data) { this.sent.push(JSON.parse(data)) }
  terminate() { this.emit('close') }
}
function fixture(t, overrides) {
  const captions = [], actions = [], stops = []
  let count = 0
  const turn = new QwenTurn('fake', {
    capture: async () => ({ image: 'frame' + ++count, bounds: { width: 1920, height: 1080 } }),
    caption: s => captions.push(s), act: a => actions.push(a), complete: s => stops.push(s), stop: s => stops.push(s), ...overrides
  }, FakeSocket, { manual: true })
  t.after(() => turn.end())
  const event = (type, data={}) => turn.receive(JSON.stringify({type,...data}))
  async function start() {
    turn.audio(Buffer.alloc(3200, 1))
    turn.finish()
    await event('session.created')
    await event('session.updated')
    await event('input_audio_buffer.committed')
  }
  return { turn, event, start, captions, actions, stops, sent: turn.socket.sent }
}
const tool = { type:'function_call', name:'desktop_action', call_id:'a1', arguments:'{"action":"click","x":300,"y":550}' }

test('buffers voice until ready, commits full frame with voice and streams caption', async t => {
  const {start, sent, event, captions, stops} = fixture(t)
  await start()
  assert.deepEqual(sent.map(e=>e.type), ['session.update','input_audio_buffer.append','input_image_buffer.append','input_audio_buffer.commit','response.create'])
  assert.equal(sent[2].image,'frame1')
  assert.equal(sent[0].session.turn_detection,null)
  await event('response.text.delta',{delta:'你'})
  await event('response.text.delta',{delta:'好'})
  await event('response.done',{response:{status:'completed'}})
  assert.deepEqual(captions,['你','你好'])
  assert.deepEqual(stops,['你好'])
})
test('transcription updates display independently and never becomes a text prompt', async t => {
  const heard=[]
  const {turn,event,sent}=fixture(t,{transcript:s=>heard.push(s)})
  const prefix='conversation.item.input_audio_transcription.'
  await event('session.created')
  await event('session.updated')
  turn.audio(Buffer.alloc(3200,1))
  await event(prefix+'delta',{text:'请',stash:'点'})
  await event(prefix+'delta',{text:'请点',stash:'击'})
  turn.finish()
  await tick()
  await event('input_audio_buffer.committed')
  assert.equal(sent.at(-1).type,'response.create')
  await event(prefix+'completed',{transcript:'请点击。'})
  await event('response.done',{response:{output:[tool]}})
  await event(prefix+'completed',{transcript:'静音占位音频'})
  assert.deepEqual(heard,['请点','请点击','请点击。'])
  assert.equal(sent[0].session.input_audio_transcription.model,'qwen3-asr-flash-realtime')
  assert.ok(sent[1].audio)
  assert.ok(!JSON.stringify(sent).includes('请点击。'))
  assert.ok(!sent.some(e=>e.item?.role==='user'))
})
test('completed speech keeps context and accepts the next utterance on one socket', async t => {
  const {start,turn,sent,event,stops}=fixture(t)
  await start()
  await event('response.done',{response:{output:[{...tool,arguments:'{"action":"done","text":"完成"}'}]}})
  assert.equal(turn.phase,'ready')
  assert.equal(sent.at(-1).item.type,'function_call_output')
  turn.resume()
  turn.audio(Buffer.alloc(3200))
  turn.finish()
  await tick()
  await event('input_audio_buffer.committed')
  await event('response.text.delta',{delta:'继续'})
  await event('response.done',{response:{output:[]}})
  assert.deepEqual(stops,['完成','继续'])
  assert.equal(sent.filter(e=>e.type==='session.update').length,1)
  assert.equal(sent.filter(e=>e.type==='input_image_buffer.append').length,2)
})
test('a shortcut is refused and the model gets one chance to click instead', async t => {
  const {start,event,actions,sent}=fixture(t)
  await start()
  await event('response.done',{response:{output:[{...tool,arguments:'{"action":"key","key":"CTRL+W"}'}]}})
  assert.equal(actions.length,0)
  assert.equal(sent.at(-1).type,'response.create')
  assert.equal(JSON.parse(sent.at(-2).item.output).ok,false)
  await event('response.done',{response:{output:[{...tool,call_id:'a2'}]}})
  assert.equal(actions[0].name,'click')
})
test('allows the safe editing shortcuts after validation', async t => {
  const { start, event, actions } = fixture(t)
  await start()
  await event('response.done', { response: { status: 'completed', output: [{ ...tool, arguments: '{"action":"key","key":"ctrl + c"}' }] } })
  assert.deepEqual(actions, [{ name: 'key', key: 'CTRL+C' }])
})
test('lets the local ground hook refine a labelled click before execution', async t => {
  const { start, event, actions } = fixture(t, {
    ground: async action => ({ ...action, x: 111, y: 222 }),
  })
  await start()
  await event('response.done', { response: { status: 'completed', output: [{ ...tool, arguments: '{"action":"click","x":300,"y":550,"target":"Save note"}' }] } })
  assert.equal(actions.length, 1)
  assert.deepEqual([actions[0].x, actions[0].y, actions[0].target], [111, 222, 'Save note'])
})
test('deduplicates function events, returns tool result and captures again before continuing', async t => {
  const {start, event, actions, sent} = fixture(t)
  await start()
  await event('response.function_call_arguments.done',{...tool,type:'response.function_call_arguments.done'})
  assert.equal(actions.length,0)
  await event('response.done',{response:{output:[tool]}})
  assert.equal(actions.length,1)
  assert.equal(sent[5].item.call_id,'a1')
  assert.equal(sent[7].image,'frame2')
  assert.equal(sent.at(-1).type,'input_audio_buffer.commit')
  await event('input_audio_buffer.committed')
  assert.equal(sent.at(-1).type,'response.create')
})
test('corrects malformed actions, then stops after repeated failures', async t => {
  for (const response of [{output:[tool,{...tool,call_id:'a2'}]}, {output:[{...tool,arguments:'{"action":"click","x":3000,"y":0}'}]}]) {
    const {start,event,actions,stops,sent}=fixture(t)
    await start()
    await event('response.done',{response})
    assert.equal(actions.length,0)
    assert.equal(stops.length,0)
    assert.equal(sent.at(-1).type,'response.create')
  }
  {
    const {start,event,actions,stops}=fixture(t)
    await start()
    for (let i=0;i<4;i++) {
      await event('response.done',{response:{output:[{...tool,call_id:'a'+i,arguments:'{"action":"click","x":3000,"y":0}'}]}})
    }
    assert.equal(actions.length,0)
    assert.equal(stops.length,1)
  }
  {
    const {start,event,actions,stops}=fixture(t)
    await start()
    await event('response.done',{response:{status:'failed',output:[tool]}})
    assert.equal(actions.length,0)
    assert.equal(stops.length,1)
  }
})
test('late responses and errors cannot act after stop or leak provider messages', async t => {
  const {start,event,turn,stops,actions}=fixture(t)
  await start()
  await event('error',{error:{code:'invalid_api_key',message:'sk-dummy-123'}})
  await event('response.done',{response:{output:[tool]}})
  turn.socket.emit('error',Error('sk-dummy-123'))
  await tick()
  assert.equal(actions.length,0)
  assert.equal(stops.length,1)
  assert.doesNotMatch(stops[0],/dummy/)
})
test('rejects done once when the last mutating action left the screen unchanged', async t => {
  const same = { image: 'same-frame', bounds: { width: 1920, height: 1080 } }
  const { start, event, actions, stops, sent } = fixture(t, { capture: async () => same })
  await start()
  await event('response.done', { response: { output: [tool] } })
  assert.equal(actions.length, 1)
  const click = sent.filter(e => e.type === 'conversation.item.create').at(-1)
  const clickResult = JSON.parse(click.item.output)
  assert.equal(clickResult.screenChanged, false)
  assert.match(clickResult.hint, /不要调用 done/)
  await event('input_audio_buffer.committed')
  const done = { type: 'function_call', name: 'desktop_action', call_id: 'd1', arguments: '{"action":"done","text":"完成"}' }
  await event('response.done', { response: { output: [done] } })
  assert.equal(stops.length, 0)
  assert.equal(sent.at(-1).type, 'response.create')
  await event('response.done', { response: { output: [{ ...done, call_id: 'd2' }] } })
  assert.deepEqual(stops, ['完成'])
})
