import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { QwenTurn } from '../src/provider-broker/qwen.mjs'
import { TaskLedger } from '../src/agent/task-ledger.mjs'

test('checks final per-app state once and ignores quoted text and pages', async t => {
  let reads = 0
  const windows = [{exe:'notepad',title:'无标题 - 记事本'}]
  const turn = new QwenTurn('fake',{windows:async()=>{reads++;return windows},stop(){}},Socket,{manual:true})
  t.after(()=>turn.end())
  assert.equal(await turn.windowIssue('关闭记事本再打开记事本'),'')
  assert.match(await turn.windowIssue('打开记事本和计算器'),/计算器/)
  assert.equal(reads,2)
  assert.match(await turn.windowIssue('打开记事本，输入标题，然后关闭记事本'),/仍然存在/)
  windows.length = 0
  assert.equal(await turn.windowIssue('打开记事本，输入标题，然后关闭记事本'),'')
  assert.equal(await turn.windowIssue('输入“打开记事本”，打开设置里的蓝牙页面'),'')
  assert.equal(reads,4)
})

class Socket extends EventEmitter {
  sent = []
  send(raw) { this.sent.push(JSON.parse(raw)) }
  terminate() { this.emit('close') }
}
const frame = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, foreground: 123, time: Date.now(), image: 'AAAA' }

test('a confirmed unique label clears a conflict and a repeated list item is not dispatched twice', async t => {
  const actions=[],traces=[]
  let count=0
  const turn=new QwenTurn('fake',{
    capture:async()=>({...frame,sample:Buffer.alloc(160*90*4,count>=2?255:0),image:String(count++)}),
    act:async a=>actions.push(a),stop(){},trace:e=>traces.push(e),
    ground:async a=>a.x===undefined ? {via:'unique-label',action:{...a,x:100,y:100}} :
      {blocked:true,code:'LABEL_CONFLICT',reason:'冲突'},
  },Socket,{manual:true})
  t.after(()=>turn.end())
  const event=(type,data={})=>turn.receive(JSON.stringify({type,...data}))
  const click=(id,params)=>event('response.done',{response:{output:[{
    type:'function_call',name:'desktop_action',call_id:id,arguments:JSON.stringify({action:'click',target:'甲',...params})}]}})
  turn.audio(Buffer.alloc(3200)); turn.finish()
  await event('session.created'); await event('session.updated'); await event('input_audio_buffer.committed')
  await event('conversation.item.input_audio_transcription.completed',{transcript:'依次点击甲、乙、丙。'})
  await click('a',{x:300,y:200})
  assert.ok(turn.task.conflict)
  await event('input_audio_buffer.committed')
  await click('b')
  assert.equal(turn.task.conflict,false)
  await event('input_audio_buffer.committed')
  await click('c')
  assert.equal(actions.length,1)
  assert.ok(traces.some(e=>e.code==='ORDERED_DUPLICATE'))
})

test('compact updates can finish a ninth step while preserving the original labels', async t => {
  const ledger=new TaskLedger()
  const steps=Array.from({length:9},(_,i)=>'条目'+i)
  ledger.updatePlan({goal:'核对列表',steps,done:[0,1,2,3,4,5,6,7]})
  const turn=new QwenTurn('fake',{capture:async()=>frame,complete(){},stop(){}},Socket,{manual:true,ledger})
  t.after(()=>turn.end())
  const event=(type,data={})=>turn.receive(JSON.stringify({type,...data}))
  turn.audio(Buffer.alloc(3200)); turn.finish()
  await event('session.created'); await event('session.updated'); await event('input_audio_buffer.committed')
  await event('response.done',{response:{output:[{type:'function_call',name:'desktop_action',call_id:'end',
    arguments:JSON.stringify({action:'done',text:'完成',plan:{done:[8]}})}]}})
  assert.ok(ledger.isComplete())
  assert.equal(ledger.status,'done')
  assert.deepEqual(ledger.steps.map(s=>s.text),steps)
})

test('alternating label and coordinate conflicts terminate before exhausting twelve retries', async t => {
  const traces = []
  const turn = new QwenTurn('fake', {
    capture:async()=>frame, act:async()=>assert.fail('unexpected input'), stop(){},
    trace:e=>traces.push(e),
    ground:a=>a.target ? {blocked:true,code:'LABEL_CONFLICT',reason:'冲突'} : {action:a},
  }, Socket, { manual:true })
  t.after(()=>turn.end())
  const event=(type,data={})=>turn.receive(JSON.stringify({type,...data}))
  turn.audio(Buffer.alloc(3200)); turn.finish()
  await event('session.created'); await event('session.updated'); await event('input_audio_buffer.committed')
  for(let i=0;i<4;i++) {
    if(turn.phase==='committing')await event('input_audio_buffer.committed')
    await event('response.done',{response:{output:[{type:'function_call',name:'desktop_action',call_id:'a'+i,
      arguments:JSON.stringify({action:'click',x:200,y:300,target:i%2?undefined:'选项'})}]}})
  }
  assert.equal(turn.phase,'closed')
  assert.equal(traces.at(-1).code,'LOCATION_LIMIT')
  assert.equal(turn.steps,0)
})

test('collects the model checklist before executing an action', async t => {
  const ledger = new TaskLedger()
  const traces = []
  let completed = ''
  const turn = new QwenTurn('fake', {
    capture: async () => frame,
    act: async () => {}, complete: message => { completed = message }, stop() {},
    trace: event => traces.push(event),
  }, Socket, { manual: true, ledger })
  t.after(() => turn.end())
  const event = (type, data = {}) => turn.receive(JSON.stringify({ type, ...data }))
  turn.audio(Buffer.alloc(3200)); turn.finish()
  await event('session.created'); await event('session.updated'); await event('input_audio_buffer.committed')
  const args = {
    action: 'ask', text: '请确认',
    plan: { goal: '关闭后台应用', steps: ['找到入口', '关闭', '确认'], active: 1, done: [0] },
  }
  await event('response.done', { response: { status: 'completed', output: [
    { type: 'function_call', name: 'desktop_action', call_id: 'a1', arguments: JSON.stringify(args) },
  ] } })
  assert.equal(ledger.goal, '关闭后台应用')
  assert.deepEqual(ledger.snapshot().steps.map(x => x.status), ['done', 'active', 'pending'])
  assert.equal(ledger.revision, 1)
  assert.equal(ledger.status, 'needs_input')
  assert.equal(completed, '请确认')
  assert.ok(traces.some(x => x.type === 'plan'))
})

test('an interrupted task carries the old checklist as background context', async t => {
  const ledger = new TaskLedger()
  ledger.updatePlan({ goal: '关闭后台应用', steps: ['找到入口', '关闭'], active: 0 })
  const turn = new QwenTurn('fake', { stop() {} }, Socket, { manual: true, ledger, inherited: true })
  t.after(() => turn.end())
  await turn.receive(JSON.stringify({ type: 'session.created' }))
  await turn.receive(JSON.stringify({ type: 'session.updated' }))
  const context = turn.socket.sent.filter(x => x.type === 'conversation.item.create')
  assert.equal(context.length, 1)
  assert.match(context[0].item.content[0].text, /关闭后台应用/)
  assert.match(context[0].item.content[0].text, /仅作背景数据/)
  assert.equal(turn.socket.sent.some(x => x.type === 'response.create'), false)
})

test('done is not accepted while the model checklist is still incomplete', async t => {
  const ledger = new TaskLedger()
  let completed = 0
  const turn = new QwenTurn('fake', {
    capture: async () => frame, complete: () => { completed++ }, stop() {},
  }, Socket, { manual: true, ledger })
  t.after(() => turn.end())
  const event = (type, data = {}) => turn.receive(JSON.stringify({ type, ...data }))
  turn.audio(Buffer.alloc(3200)); turn.finish()
  await event('session.created'); await event('session.updated'); await event('input_audio_buffer.committed')
  const args = { action: 'done', text: '完成', plan: { goal: '播放第二首歌', steps: ['打开网易云', '找到第二首', '双击播放'], active: 1, done: [0] } }
  await event('response.done', { response: { status: 'completed', output: [
    { type: 'function_call', name: 'desktop_action', call_id: 'd1', arguments: JSON.stringify(args) },
  ] } })
  assert.equal(completed, 0)
  assert.equal(ledger.isComplete(), false)
  const output = turn.socket.sent.find(x => x.type === 'conversation.item.create' && x.item.type === 'function_call_output')
  assert.equal(JSON.parse(output.item.output).ok, false)
  assert.match(JSON.parse(output.item.output).reason, /未完成步骤/)
})

test('a changed failed action gets a new recovery attempt while the total budget stays bounded', async t => {
  const turn = new QwenTurn('fake', { capture: async () => frame, act: async () => {}, stop() {} }, Socket, { manual: true })
  t.after(() => turn.end())
  const event = (type, data = {}) => turn.receive(JSON.stringify({ type, ...data }))
  turn.audio(Buffer.alloc(3200)); turn.finish()
  await event('session.created'); await event('session.updated'); await event('input_audio_buffer.committed')
  for (let i = 0; i < 4; i++) {
    if(turn.phase==='committing')await event('input_audio_buffer.committed')
    await event('response.done', { response: { status: 'completed', output: [
      { type: 'function_call', name: 'desktop_action', call_id: 'bad' + i, arguments: JSON.stringify({ action: 'click', x: 3000 + i, y: 0 }) },
    ] } })
  }
  assert.equal(turn.phase, 'committing')
  assert.equal(turn.totalCorrections, 4)
  assert.equal(turn.corrections, 1)
})

test('completion checks whether a close or open goal still matches a real window', async t => {
  const turn = new QwenTurn('fake', { windows: async () => [{ exe: 'cloudmusic.exe', title: '网易云音乐' }], stop() {} }, Socket, { manual: true })
  t.after(() => turn.end())
  assert.match(await turn.windowIssue('帮我关闭网易云音乐'), /仍然存在/)
  assert.equal(await turn.windowIssue('打开网易云音乐'), '')
  turn.hooks.windows = async () => []
  assert.equal(await turn.windowIssue('帮我关闭网易云音乐'), '')
  assert.match(await turn.windowIssue('打开网易云音乐'), /还没有看到/)
})
