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
  assert.equal(sent.at(-1).type,'input_audio_buffer.commit')
  assert.equal(sent.at(-2).image,'frame2')
  assert.equal(JSON.parse(sent.at(-4).item.output).ok,false)
  await event('input_audio_buffer.committed')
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
    assert.equal(sent.at(-1).type,'input_audio_buffer.commit')
    assert.equal(sent.at(-2).image,'frame2')
  }
  {
    const {start,event,actions,stops}=fixture(t)
    await start()
    for (let i=0;i<4;i++) {
      if(i)await event('input_audio_buffer.committed')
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
test('rejects repeated done when the last mutating action left the screen unchanged', async t => {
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
  assert.equal(sent.at(-1).type, 'input_audio_buffer.commit')
  await event('input_audio_buffer.committed')
  await event('response.done', { response: { output: [{ ...done, call_id: 'd2' }] } })
  assert.equal(stops.length, 1)
  assert.match(stops[0], /无法确认/)
})

test('remote-only animation after a missed click is weak evidence and cannot become done', async t => {
  let n=0
  const make=()=>{
    const id=++n, sample=Buffer.alloc(160*90*4)
    if(id>=2) {
      const value=id%2?180:255
      for(let y=10;y<75;y++) for(let x=10;x<125;x++) sample[(y*160+x)*4]=value
    }
    return {id:1,foreground:1,bounds:{width:1001,height:1001},scaleFactor:1,
      frame_id:id,time:Date.now(),image:'frame'+id,sample}
  }
  const {start,event,turn,actions,stops,sent}=fixture(t,{capture:async()=>make()})
  const outputs=()=>sent.filter(e=>e.type==='conversation.item.create'&&e.item.type==='function_call_output')
    .map(e=>JSON.parse(e.item.output))
  await start()
  await event('response.done',{response:{output:[{...tool,arguments:'{"action":"click","x":900,"y":900}'}]}})
  assert.equal(actions.length,1)
  assert.equal(outputs().at(-1).evidence,'scene')
  assert.match(outputs().at(-1).hint,/目标区域以外/)
  await event('input_audio_buffer.committed')
  const done={...tool,call_id:'d1',arguments:'{"action":"done","text":"完成"}'}
  await event('response.done',{response:{output:[done]}})
  assert.equal(stops.length,0)
  assert.equal(turn.phase,'committing')
  await event('input_audio_buffer.committed')
  await event('response.done',{response:{output:[{...done,call_id:'d2'}]}})
  assert.equal(stops.length,1)
  assert.match(stops[0],/目标区域以外/)
  assert.equal(actions.length,1)
})

test('grounded candidate bounds reach both preflight guard and final recheck', async t => {
  const region={x:450,y:520,width:120,height:60}, seen=[]
  const {start,event,actions}=fixture(t,{
    ground:async a=>({action:{...a,x:500,y:550},via:'label',region}),
    beforeAction:(frame,action,options)=>seen.push(options.regions),
    act:(action,frame,options)=>{actions.push(action);seen.push(options.regions)},
  })
  await start()
  await event('response.done',{response:{output:[{...tool,arguments:'{"action":"click","x":500,"y":550,"target":"月亮"}'}]}})
  assert.equal(actions.length,1)
  assert.deepEqual(seen,[[region],[region]])
})

test('a failed launch or foreground race cannot dispatch typing or claim success', async t => {
  for (const result of [{ok:false},{ok:true,handle:123n}]) {
    const {start,event,actions,turn,stops} = fixture(t,{launch:async()=>result})
    await start()
    await event('response.done',{response:{output:[{...tool,name:'open_apps',arguments:'{"targets":["记事本"]}'}]}})
    await event('input_audio_buffer.committed')
    await event('response.done',{response:{output:[{...tool,arguments:'{"action":"type","text":"甲"}'}]}})
    assert.equal(turn.phase,'closed')
    assert.equal(actions.length,0)
    assert.equal(stops.length,1)
  }
})

test('a plain text success cannot bypass a rejected done, next turn starts clean',async t=>{
  const {start,event,turn,stops,captions}=fixture(t)
  await start()
  await event('conversation.item.input_audio_transcription.completed',{transcript:'打开记事本'})
  await event('response.done',{response:{output:[{...tool,arguments:'{"action":"done"}'}]}})
  assert.equal(turn.phase,'committing')
  await event('input_audio_buffer.committed')
  await event('response.text.delta',{delta:'已完成'})
  await event('response.done',{response:{output:[]}})
  assert.equal(turn.phase,'ready')
  assert.ok(!captions.includes('已完成'))
  assert.match(stops[0],/无法确认/)
  turn.resume()
  assert.equal(turn.task.warned,false)
  assert.equal(turn.task.history.length,0)
})

test('a late visible result is shown to the model without repeating the action',async t=>{
  let n=0
  const {start,event,actions,turn,sent,stops}=fixture(t,{capture:async()=>{
    const changed=++n>2
    return {image:changed?'fresh':'same',sample:Buffer.alloc(160*90*4,changed?255:0),
      foreground:1,bounds:{width:100,height:100}}
  }})
  const done={...tool,call_id:'d',arguments:'{"action":"done","text":"完成"}'}
  await start()
  await event('response.done',{response:{output:[tool]}})
  await event('input_audio_buffer.committed')
  await event('response.done',{response:{output:[done]}})
  assert.equal(turn.phase,'committing')
  assert.equal(sent.at(-2).image,'fresh')
  await event('input_audio_buffer.committed')
  await event('response.done',{response:{output:[{...done,call_id:'d2'}]}})
  assert.deepEqual(stops,['完成'])
  assert.equal(actions.length,1)
})

test('cancellation during grounding drops the pending click', async t=>{
  let release
  const {start,event,turn,actions}=fixture(t,{ground:()=>new Promise(resolve=>{release=resolve})})
  await start()
  const task=event('response.done',{response:{output:[tool]}})
  turn.end()
  release({name:'click',x:10,y:20})
  await task
  assert.equal(actions.length,0)
})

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

test('a label-only click uses a unique UIA resolution once and never executes an unresolved point',async t=>{
  for (const resolved of [true,false]) {
    let attempts=0
    const {start,event,actions}=fixture(t,{ground:a=>{
      attempts++
      return resolved?{via:'unique-label',action:{...a,x:50,y:120}}:{blocked:true}
    }})
    await start()
    await event('response.done',{response:{output:[{...tool,arguments:'{"action":"click","target":"蓝莓"}'}]}})
    assert.equal(attempts,1)
    assert.equal(actions.length,Number(resolved))
    if(resolved)assert.equal(actions[0].x,50)
  }
})

test('on first conflict a fresh full frame and same-frame crop precede the retry decision',async t=>{
  const trace=[], seen=[]
  const make=id=>({image:'jpg'+id,frame_id:id,time:Date.now(),bounds:{width:1200,height:800},width:1200,height:800,quality:86,bytes:120})
  const {start,event,sent,actions}=fixture(t,{
    trace:e=>trace.push(e),capture:async()=>make(1),
    ground:(a,f,opts)=>opts.retry?{action:a,via:'point-label'}:{blocked:true,code:'LABEL_CONFLICT',reason:'conflict'},
    inspect:async(name,args,before)=>{
      seen.push([name,args.x,args.y,before.frame_id])
      return {frame:{...make(2),zoom:{...make(2),image:'crop',region:{x:200,y:400,width:200,height:300}}}}
    }
  })
  await start()
  await event('response.done',{response:{output:[tool]}})
  assert.equal(actions.length,0)
  assert.deepEqual(seen,[['retry',300,550,1]])
  assert.deepEqual(sent.filter(e=>e.type==='input_image_buffer.append').map(e=>e.image),['jpg1','jpg2','crop'])
  assert.deepEqual(trace.filter(e=>e.type==='frame_sent').map(e=>e.frame_id),[1,2,2])
  assert.ok(trace.filter(e=>e.type==='frame_sent').every(e=>e.sentAt>=e.capturedAt && e.ageMs>=0 && e.bytes && e.quality))
  assert.ok(!JSON.stringify(trace).includes('jpg'))
  assert.equal(sent.filter(e=>e.type==='response.create').length,1)
  await event('input_audio_buffer.committed')
  await event('response.done',{response:{output:[{...tool,call_id:'next',arguments:JSON.stringify({action:'click',target:'菜单',space:'zoom',x:500,y:500})}]}})
  assert.equal(actions.length,1)
  assert.deepEqual([actions[0].x,actions[0].y],[300,550])
  assert.equal(trace.find(e=>e.type==='action').frame_id,2)
})

test('normal first action has one decision and no observation request',async t=>{
  let inspected=0,checked=0
  const {start,event,sent,actions}=fixture(t,{inspect:()=>inspected++,beforeAction:()=>checked++})
  await start()
  await event('response.done',{response:{output:[tool]}})
  assert.equal(actions.length,1)
  assert.equal(checked,1)
  assert.equal(inspected,0)
  assert.equal(sent.filter(e=>e.type==='response.create').length,1)
})
test('a stale target cannot cause dispatch or a retry from the same frame',async t=>{
  const {start,event,actions,stops,sent}=fixture(t,{
    capture:async()=>({image:'first',bounds:{width:1200,height:800},frame_id:1}),
    beforeAction:()=>{throw Object.assign(Error(),{code:'STALE_FRAME'})},
    inspect:async(name,args,f)=>({frame:f})
  })
  await start()
  await event('response.done',{response:{output:[tool]}})
  assert.equal(actions.length,0)
  assert.equal(stops.length,1)
  assert.equal(sent.filter(e=>e.type==='input_image_buffer.append').length,1)
})
test('interrupting an active tool prevents any late frame upload',async t=>{
  let release
  const {start,event,turn,sent}=fixture(t,{inspect:()=>new Promise(r=>{release=r})})
  await start()
  const pending=event('response.done',{response:{output:[{...tool,name:'observe_screen',arguments:'{}'}]}})
  await tick()
  turn.end()
  release({frame:{image:'late'}})
  await pending
  assert.equal(sent.filter(e=>e.type==='input_image_buffer.append').length,1)
})
