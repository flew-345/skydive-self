import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {TaskManager} from '../src/agent/task-manager.mjs'
import {QwenTurn} from '../src/provider-broker/qwen.mjs'

// Full offline speech -> decision -> delivery -> receipt, including stale inputs.
// No OS integration, network, credentials or provider transcripts.
const goal = '找到示例并打开'
const click = {action:'click', x:400, y:600, target:'示例'}
const done = {action:'done', evidence:'内容已经打开', text:'已打开'}
function fixture(t, propose, overrides={}) {
  const requests=[], inputs=[], sockets=[], logs=[]
  class Socket extends EventEmitter {
    writes=[]
    constructor(){ super(); sockets.push(this) }
    send(data){ this.writes.push(JSON.parse(data)) }
    terminate(){}
  }
  const manager = new TaskManager()
  const capture = async () => ({
    id:1, foreground:12, bounds:{x:0,y:0,width:1001,height:1001},
    frameId:inputs.length+1, image:'image-'+inputs.length
  })
  const request = async (_, {body}) => {
    requests.push(JSON.parse(body))
    const args = await propose(requests.length)
    return Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{
      function:{name:args.name??'desktop_action',arguments:JSON.stringify(args)}
    }]}}]})
  }
  const turn = new QwenTurn('mock', {
    capture, log:(event,fields)=>logs.push({event,fields}), caption(){}, complete(){}, stop(){},
    act:async action=>{ inputs.push(action); return {sentPoint:{x:410,y:590}} },
    ...overrides
  }, Socket, {manager, localEndpoint:true, workspaceId:'ws-mock',request})
  t.after(()=>{turn.end();manager.clear()})
  const send=(type,more={})=>turn.receive(JSON.stringify({type,...more}))
  const ready=async()=>{await send('session.created');await send('session.updated')}
  async function begin(){
    turn.audio(Buffer.alloc(3200))
    turn.image(await capture())
    turn.finish()
    await ready()
    await send('input_audio_buffer.committed',{item_id:'first'})
    await send('conversation.item.input_audio_transcription.completed',{item_id:'first',transcript:goal})
  }
  async function until(predicate){
    for(let n=0;n<100&&!predicate();n++)await delay(10)
    assert.ok(predicate(),logs.map(x=>x.event).join(','))
  }
  return {turn,requests,inputs,sockets,logs,begin,ready,until}
}

test('actual dispatch survives projection; local feedback does not submit more microphone input',async t=>{
  const f=fixture(t, n=>n===1?click:done)
  await f.begin()
  await f.until(()=>f.turn.phase==='ready')
  assert.equal(f.inputs.length,1)
  assert.equal(f.requests.length,2)
  const [state,full]=f.requests[1].messages[1].content
  const packet=JSON.parse(state.text)
  assert.deepEqual(packet.task.recentClicks[0].aim,[400,600])
  assert.deepEqual(packet.task.recentClicks[0].dispatched,[410,590])
  assert.deepEqual(packet.spokenInOrder,[goal])
  assert.equal(full.image_url.url,'data:image/jpeg;base64,image-1')
  assert.equal(f.sockets[0].writes.filter(x=>x.type==='input_audio_buffer.commit').length,1)
  assert.ok(f.sockets[0].writes.every(x=>!JSON.stringify(x).includes('image-')))
})

for(const mode of ['full','partial','dedup','failed'])test('history sheet is described only on actual delivery '+mode,async t=>{
  let id=0
  const f=fixture(t,n=>n===1?click:n===2?{action:'wait',ms:0}:done,{
    recall(){},capture:async()=>({id:1,foreground:12,bounds:{x:0,y:0,width:1001,height:1001},
      visualGeneration:1,frameId:++id,time:Date.now(),image:'full-'+id}),
    visualEvents:()=>[11,21].map(n=>({lookback:'event'+n,ageMs:3000-100*n,kind:'beforeChange'})),
    visualNote:()=> '回看提示 event21',
    alignVisual:(s,l)=>mode==='failed'?undefined:mode==='dedup'?l:s,
    visualContext:({action})=>action.name==='click'?{kind:'sequence',previousId:11,image:'composite',
      frameIds:mode==='partial'?[11,12]:[11,21],instruction:'时间图例',count:2}:undefined
  })
  await f.begin()
  await f.until(()=>f.turn.phase==='ready')
  const content=f.requests[1].messages[1].content
  const packet=JSON.parse(content[0].text)
  const receipt=JSON.parse(packet.recent.at(-1).receipt)
  assert.equal(packet.task.visualEvents.length,2)
  assert.match(content.at(-1).image_url.url,/full-/)
  if(['full','partial'].includes(mode)){
    assert.equal(content.length,3)
    assert.match(content[1].image_url.url,/composite/)
    assert.equal(receipt.visualContext,'时间图例')
    assert.doesNotMatch(receipt.visualObservation,/回看提示|event12/)
    assert.match(receipt.visualObservation,mode==='full'?/event11、event21/:/第1幅为event11/)
    assert(f.logs.some(r=>r.event==='desktop_request'&&r.fields.tile1===11))
  }else{
    assert.equal(content.length,2)
    assert.equal(receipt.visualObservation,'回看提示 event21')
    assert.equal(receipt.visualContext,undefined)
  }
  assert.doesNotMatch(f.requests[2].messages[1].content[0].text,/时间图例|当前附带/)
  assert.ok(f.sockets[0].writes.every(w=>!JSON.stringify(w).includes('composite')))
  assert.deepEqual(f.inputs.map(a=>a.name),['click','wait'])
})

test('a retired turn cannot dispatch a late grounding result',async t=>{
  const gate=Promise.withResolvers()
  let started=false
  const f=fixture(t,()=>click,{ground:()=>{started=true;return gate.promise}})
  await f.begin()
  await f.until(()=>started)
  f.turn.end()
  gate.resolve({action:{name:'click',x:456,y:578},via:'coordinates'})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(f.inputs.length,0)
  assert.equal(f.requests.length,1)
})

test('R2 capacity handoff keeps the task and does not resend a completed input',async t=>{
  const f=fixture(t,n=>n===1?click:n<=8?{action:'wait',ms:0}:done)
  await f.begin()
  await f.until(()=>f.sockets.length===2)
  await f.ready()
  await f.until(()=>f.turn.phase==='ready')
  assert.deepEqual(f.inputs.map(a=>a.name),['click',...Array(7).fill('wait')])
  assert.equal(f.requests.length,9)
  assert.equal(f.logs.filter(e=>e.event==='rotate').length,1)
  assert.deepEqual(JSON.parse(f.requests[8].messages[1].content[0].text).spokenInOrder,[goal])
  assert.equal(f.sockets.flatMap(s=>s.writes).filter(e=>e.type==='input_audio_buffer.commit').length,1)
})

for(const changed of [false,true])test('eighth reply click retains its pair only inside the same surface; generation change='+changed,async t=>{
  let id=0
  const f=fixture(t,n=>n<8?{action:'wait',ms:0}:n===8?click:done,{
    recall(){},capture:async()=>({id:1,foreground:12,bounds:{x:0,y:0,width:1001,height:1001},
      visualGeneration:changed&&f.sockets.length===2?2:1,frameId:++id,time:Date.now(),image:'fresh-'+id}),
    visualContext:({action,before})=>action.name==='click'?{
      kind:'pair',instruction:'上一击',image:'pair-before-after',previousId:before.frameId,count:2}:undefined
  })
  await f.begin()
  await f.until(()=>f.sockets.length===2)
  await f.ready()
  await f.until(()=>f.turn.phase==='ready')
  assert.equal(f.inputs.filter(x=>x.name==='click').length,1)
  assert.equal(f.requests.length,9)
  const c=f.requests[8].messages[1].content
  assert.equal(c.length,changed?2:3)
  assert.equal(c[0].text.includes('第8步局部对照'),!changed)
  assert.match(c.at(-1).image_url.url,/fresh-/)
  if(!changed)assert.match(c[1].image_url.url,/pair-before-after/)
  assert.equal(f.turn.visual.clickPair,null)
})

test('returning to ready releases request images and allows reuse of the voice connection',async t=>{
  const f=fixture(t, n=>n%2 ? click : done)
  await f.begin()
  await f.until(()=>f.turn.phase==='ready')
  const client=f.turn.channels.decisions
  assert.deepEqual(client.lastImages,[])
  assert.deepEqual(client.images,[])
  assert.deepEqual(client.actions,[])
  assert.equal(f.turn.visual.clickPair,null)
  assert.equal(f.turn.liveFrame,null)
  assert.equal(f.turn.frame,null)
  f.turn.resume()
  f.turn.audio(Buffer.alloc(3200))
  const fresh={id:1,foreground:12,bounds:{x:0,y:0,width:1001,height:1001},image:'new-turn'}
  f.turn.hooks.capture=async()=>f.inputs.length===1 ? fresh : {...fresh,image:'opened'}
  f.turn.image({...fresh,image:'speech-start'})
  f.turn.finish()
  await f.until(()=>f.turn.phase==='committing')
  await f.turn.receive(JSON.stringify({type:'input_audio_buffer.committed',item_id:'next'}))
  await f.turn.receive(JSON.stringify({type:'conversation.item.input_audio_transcription.completed',item_id:'next',transcript:'打开新示例'}))
  await f.until(()=>f.turn.phase==='ready')
  assert.equal(f.sockets.length,1)
  assert.equal(f.inputs.length,2)
  assert.equal(f.requests.length,4)
  const content=f.requests[2].messages[1].content
  assert.deepEqual(JSON.parse(content[0].text).spokenInOrder,['打开新示例'])
  assert.deepEqual(JSON.parse(content[0].text).recent,[])
  assert.doesNotMatch(JSON.stringify(content),/image-[01]/)
  assert.match(content.at(-1).image_url.url,/new-turn$/)
})
