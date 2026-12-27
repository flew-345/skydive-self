import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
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
  const actions = [], stops = []
  const turn = new QwenTurn('fake', {
    act: a => actions.push(a), complete: s => stops.push(s), stop: s => stops.push(s), ...overrides
  }, FakeSocket, { localEndpoint:true, request:async()=>assert.fail('Unexpected desktop request') })
  t.after(() => turn.end())
  return {turn,stops,actions}
}

test('DashScope billing errors before session.updated show a local message and close safely',async t=>{
  for(const event of [{code:'Arrearage',message:'provider details'},{type:'error',error:{code:'Arrearage'}}]){
    const {turn,stops,actions}=fixture(t)
    await turn.receive(JSON.stringify({type:'session.created'}))
    await turn.receive(JSON.stringify(event))
    assert.equal(turn.phase,'closed')
    assert.match(stops[0],/账户欠费/)
    assert.doesNotMatch(stops[0],/provider/)
    assert.equal(actions.length,0)
  }
})

test('websocket quota refusal is distinct from an ordinary disconnect and does not echo server detail',async t=>{
  const {turn,stops}=fixture(t)
  turn.socket.emit('close',1007,Buffer.from('Allocated quota exceeded, private detail'))
  assert.match(stops[0],/配额/)
  assert.doesNotMatch(stops[0],/private/)
})
