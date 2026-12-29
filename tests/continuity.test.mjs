import test from 'node:test'
import assert from 'node:assert/strict'
import {VisionFeed} from '../src/main/vision-feed.mjs'
import {TaskSession} from '../src/agent/task-state.mjs'
import {send} from '../src/turn/messaging.mjs'
import {sessionFor} from '../src/provider-broker/realtime-tools.mjs'
import {Desktop} from '../src/provider-broker/deepseek-desktop.mjs'
import {describeStop} from '../src/agent/diagnostics.mjs'

function scenario(t){
  const owner={task:{work:{revision:0}}}
  const feed=new VisionFeed(()=>{}, {memory:{packed:true},evidence:()=>({})})
  feed.start(owner,null,{speechAt:0})
  clearTimeout(feed.timer)
  t.after(()=>feed.stop())
  const add=(time,foreground=41)=>{
    const preview={isEmpty:()=>false,getSize:()=>({width:100,height:60}),resize:()=>preview,
      toJPEG:()=>Buffer.from('preview'+time)}
    const f={time,frameId:time+1,image:'full'+time,id:1,foreground,scaleFactor:2,
      bounds:{x:0,y:0,width:1440,height:960},preview}
    feed.remember(f)
    return f
  }
  const a=add(0)
  feed.memory.keepSpeechImage(a)
  const get=(k,r,c)=>feed.recall(owner,k,r,c)
  return {feed,owner,get,add,a}
}

test('speech → same crosses the ordinary archive limit and reuses the original resolution',async t=>{
  const {feed,owner,get,add,a}=scenario(t)
  const ref=add(26100),b=add(27567)
  const past=get('speech',ref,b)
  assert.equal(past.image,a.image)
  assert(!feed.memory.samples.some(s=>s.frameId===a.frameId))
  assert(!feed.memory.evidencePair(a.frameId,b))
  assert(!feed.memory.recall('event',ref,b,a.frameId))
  const c=add(28497)
  assert.equal(get('same',b,c).image,a.image)
  const view=await feed.compareHistory(owner,past,c,{x:310,y:120})
  assert.equal(view.latest,c)
  assert.equal(get('same',c,add(29200)).image,a.image)
  assert(!get('same',c,add(30000)))
})

test('late speech reads retain one charged preview after a minute and no native frame',t=>{
  const {feed,get,add,a}=scenario(t)
  let ref=a
  for(let i=500;i<=120000;i+=500){
    const now=add(i)
    assert.ok(feed.memory.used<=feed.memory.budget)
    if(i===60000)assert.equal(get('speech',ref,now).full,true)
    if(i===60500||i===81000||i===106000||i===113000){
      const p=get(i===60500?'same':'speech',ref,now)
      assert.equal(p.frameId,a.frameId)
      assert.equal(p.full,undefined)
      assert.equal(Buffer.from(p.image,'base64').toString(),'preview0')
      assert.equal(feed.memory.used,feed.memory.bytes+feed.memory.hotBytes+feed.memory.marker.bytes)
      assert(!feed.memory.marker.image)
    }
    ref=now
  }
  const switched=add(120500,42)
  assert(!get('speech',switched,switched))
  assert(!get('same',ref,switched))
  feed.stop()
  assert.equal(feed.memory.used,0)
})

test('same cannot follow a replaced onset marker, revision or feed',t=>{
  const {feed,owner,get,add}=scenario(t)
  const b=add(400),c=add(600)
  assert(get('speech',b,c))
  owner.task.work.revision++
  assert(!get('same',c,c))
  assert(get('speech',b,c))
  feed.memory.marker=feed.memory.samples[1]
  assert(!get('same',c,c))
  feed.stop()
  assert(!get('same',c,c))
})

const ok=()=>Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[
  {function:{name:'desktop_action',arguments:'{"action":"click","x":320,"y":91}'}}]}}]})
const bad=(finish_reason,message)=>Response.json({choices:[{finish_reason,message}]})
function mock(answers,change={}){
  const logs=[],requests=[],received=[],job=new TaskSession()
  const ds=new Desktop('dummy',null,async(url,o)=>{
    requests.push(JSON.parse(o.body))
    return answers[requests.length-1]()
  })
  const frame={id:1,foreground:8,visualGeneration:2,frameId:8,image:'old'}
  ds.collect('input_image_buffer.append',{image:'aux'})
  ds.collect('input_image_buffer.append',frame)
  ds.collect('conversation.item.create',{item:{type:'message',content:[{text:'observation'}]}})
  let done
  const result=new Promise(r=>{done=r})
  const turn={channels:{decisions:ds},socket:{},ownerEpoch:job.task.epoch,task:job.task,
    frame,phase:'reply',sequence:0,job,semantic:true,sessionOptions:()=>sessionFor(false,true,true,true),
    nextFrame:async()=>({...frame,image:'fresh',frameId:9}),media:{record(){}},
    log:(event,data)=>logs.push({event,time:new Date().toISOString(),...data}),
    stopFor:(cause,msg)=>done({cause,msg}),receive:async s=>{received.push(JSON.parse(s));done({ok:true})},...change}
  send(turn,'response.create')
  return {logs,requests,received,result,turn,ds}
}
test('events are re-offered on the retry frame and expired events leave the request',async()=>{
  for(const keep of [true,false]){
    const event={lookback:'event3',kind:'beforeChange'}
    const a=mock([()=>bad('tool_calls',{tool_calls:[{},{}]}),ok],{
      historyEnabled:true,visual:{observations:{project(){},clear(){}}},
      hooks:{visualEvents:f=>f.frameId===8?[{...event,ageMs:80}]:keep?[{...event,ageMs:190}]:undefined}
    })
    assert.deepEqual(await a.result,{ok:true})
    const states=a.requests.map(b=>JSON.parse(b.messages[1].content[0].text).task)
    assert.equal(states[0].visualEvents[0].ageMs,80)
    assert.deepEqual(states[1].visualEvents,keep?[{...event,ageMs:190}]:undefined)
  }
})
test('a failed decision can refresh the screen once, with one delivered proposal and no extra tool history',async()=>{
  const many=bad('tool_calls',{tool_calls:[{},{}]})
  const a=mock([()=>many,ok])
  assert.ok((await a.result).ok)
  assert.equal(a.requests.length,2)
  assert.equal(a.received.length,1)
  assert.equal(a.ds.actions.length,1)
  assert.equal(a.turn.frame.frameId,9)
  const c=a.requests[1].messages[1].content
  assert.deepEqual(c.slice(1).map(r=>r.image_url.url.split(',')[1]),['aux','fresh'])
  assert.equal(JSON.parse(c[0].text).context[0],'observation')
  assert.equal(a.logs.find(r=>r.event==='desktop_retry').reason,'multiple_calls')
  assert(a.logs.some(r=>r.event==='desktop_recovered'))
})
test('stop, changed foreground and interrupted ownership cannot deliver a recovery click',async()=>{
  for(const change of [{foreground:19},{visualGeneration:5}]){
    const a=mock([()=>bad('stop',{}),ok],{nextFrame:async()=>({id:1,foreground:8,visualGeneration:2,image:'new',...change})})
    assert.equal((await a.result).cause,'provider_error')
    assert.equal(a.logs.at(-1).reason,'surface_changed')
    assert.equal(a.requests.length,1)
    assert.equal(a.received.length,0)
  }
  const a=mock([()=>bad('stop',{}),ok],{nextFrame:async()=>{a.ds.stop();return a.turn.frame}})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(a.requests.length,1)
  assert.equal(a.received.length,0)
  assert.equal(a.ds.actions.length,0)
})
test('no automatic billing/auth/filter retries or raw error bodies, diagnostics distinguish failures',async()=>{
  for(const status of [400,401,402,403,429]){
    const a=mock([()=>new Response('private token',{status}),ok])
    assert.equal((await a.result).cause,'provider_error')
    assert.equal(a.requests.length,1)
    assert.equal(a.logs.at(-1).httpStatus,status)
    assert.ok(!JSON.stringify(a.logs).includes('private token'))
  }
  const blocked=mock([()=>bad('content_filter',{}),ok])
  assert.equal((await blocked.result).cause,'provider_error')
  assert.equal(blocked.requests.length,1)
  for(const [reason,f] of [
    ['empty_response',()=>bad('stop',{content:' '})],
    ['invalid_json',()=>new Response('<secret>')],
    ['invalid_args_json',()=>bad('tool_calls',{tool_calls:[{function:{name:'look',arguments:'secret'}}]})],
    ['incomplete',()=>bad('length',{})],
    ['network_error',()=>{throw Error('secret')}],
    ['http_error',()=>new Response('secret',{status:503})]
  ]){
    const a=mock([f,f,ok])
    assert.equal((await a.result).cause,'provider_error')
    assert.equal(a.requests.length,2)
    assert.equal(a.logs.at(-1).reason,reason)
    assert(!JSON.stringify(a.logs).includes('secret'))
    const text=describeStop([...a.logs,{event:'end',time:new Date().toISOString(),cause:'provider_error'}])
    assert(text.includes(reason))
    assert.equal(a.ds.actions.length,0)
  }
})
test('delivery exception after a valid reply is never retried',async()=>{
  const a=mock([ok,ok],{receive:()=>{throw Error('handler')}})
  assert.equal((await a.result).cause,'provider_error')
  assert.equal(a.requests.length,1)
  assert.equal(a.logs.at(-1).reason,'delivery_error')
})
