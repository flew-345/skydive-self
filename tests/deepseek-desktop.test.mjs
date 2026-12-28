import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {TaskManager} from '../src/agent/task-manager.mjs'
import {QwenTurn} from '../src/provider-broker/qwen.mjs'
class Socket extends EventEmitter{
 sent=[]
 send(raw){this.sent.push(JSON.parse(raw))}
 terminate(){}
}
const goal='在我的收藏中打开正确的文件'
const click={action:'click',goal,x:320,y:455}
const done={action:'done',text:'完成',evidence:'文件名匹配，内容已显示'}
function make(t,fn){
 const manager=new TaskManager(),requests=[],actions=[],logs=[],dialogue=[]
 const capture=async()=>({id:1,foreground:42,bounds:{width:1000,height:1000},image:'frame'+actions.length})
 const request=async(url,opts)=>{
   requests.push(JSON.parse(opts.body))
   const args=await fn(requests.length)
   return Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{function:{name:args.targets?'open_apps':args.lookback?'look':'desktop_action',arguments:JSON.stringify(args)}}]}}]})
 }
 const turn=new QwenTurn('fake',{capture,log:e=>logs.push(e),dialogue:e=>dialogue.push(e),transcript(){},complete(){},stop(){},caption(){},act:async a=>actions.push(a)},Socket,{workspaceId:'ws-fake',localEndpoint:true,manager,request})
 t.after(()=>{turn.end();manager.clear()})
 const ev=(type,data={})=>turn.receive(JSON.stringify({type,...data}))
 async function begin(early=false){
   turn.audio(Buffer.alloc(3200));turn.image(await capture());turn.finish()
   await ev('session.created');await ev('session.updated')
   const trans=()=>ev('conversation.item.input_audio_transcription.completed',{item_id:'id',transcript:goal})
   if(early)await trans()
   await ev('input_audio_buffer.committed',{item_id:'id'})
   if(!early)await trans()
 }
 return {manager,turn,requests,actions,logs,begin,ev,request,dialogue}
}
for(const early of [false,true])test('transcript before commit='+early+'; only DeepSeek proposes and ends',async t=>{
 const a=make(t,n=>n===1?click:done)
 await a.begin(early)
 for(let i=0;i<60&&a.manager.current?.status!=='complete';i++)await delay(20)
 assert.equal(a.actions.length,1,a.logs.join(','))
 assert.equal(a.manager.current.status,'complete',a.logs.join(','))
 assert.equal(a.requests.length,2)
 assert.ok(a.requests.every(b=>b.model==='deepseek-v4.1-flash'))
 assert.ok(JSON.stringify(a.requests[1]).includes('frame1'))
 assert.ok(JSON.stringify(a.requests[0]).includes(goal))
 assert.ok(!a.turn.socket.sent.some(e=>e.type==='response.create'||e.type==='input_image_buffer.append'||e.session?.tools))
})
test('abort with pending request ignores late action; Qwen output ignored',async t=>{
 let release
 const a=make(t,()=>new Promise(resolve=>release=resolve))
 await a.begin()
 await a.ev('response.done',{response:{output:[{type:'function_call',name:'desktop_action',call_id:'stale',arguments:JSON.stringify(click)}]}})
 a.turn.end()
 release(click)
 await delay(30)
 assert.equal(a.actions.length,0)
})
test('second spoken instruction reaches DeepSeek after the action',async t=>{
 const a=make(t,n=>{
   if(n===1){a.turn.revisionVoice=[Buffer.alloc(3200)];return click}
   return done
 })
 await a.begin()
 for(let i=0;i<80&&!a.turn.desktop.voice;i++)await delay(20)
 assert.ok(a.turn.desktop.voice,a.logs.join(','))
 await a.ev('input_audio_buffer.committed',{item_id:'rev'})
 await a.ev('conversation.item.input_audio_transcription.completed',{item_id:'rev',transcript:'就到这里'})
 for(let i=0;i<30&&a.requests.length<2;i++)await delay(20)
 assert.deepEqual(JSON.parse(a.requests[1].messages[1].content[0].text).spokenInOrder,[goal,'就到这里'])
 assert.equal(a.actions.length,1)
})

for(const conditional of [true,false])test('changed screen, explicit model opt-in = '+conditional,async t=>{
 const a=make(t,n=>{
   if(n>1)return conditional&&n===2?{...click,x:800}:done
   a.turn.frame.time=100
   a.turn.frame.sample=Buffer.alloc(57600)
   a.turn.liveFrame={...a.turn.frame,image:'newest',time:200,sample:Buffer.alloc(57600,255)}
   return conditional?{...click,onChange:'inspect'}:click
 })
 await a.begin()
 for(let i=0;i<60&&a.manager.current?.status!=='complete';i++)await delay(20)
 assert.equal(a.actions.length,1,a.logs.join(','))
 assert.equal(a.actions[0].x,conditional?800:320)
 assert.equal(a.logs.includes('conditional_inspect'),conditional)
 if(conditional)assert.ok(JSON.stringify(a.requests[1]).includes('newest'))
 assert.equal(a.manager.current.status,'complete')
})

test('an explicit repeat after completion still runs, retaining no prior clicks',async t=>{
 const a=make(t,n=>n%2===1?{action:'click',x:320,y:455}:done)
 await a.begin()
 await until(a,()=>a.turn.phase==='ready')
 const first=a.manager.current
 await nextSpeech(a,goal)
 await until(a,()=>a.turn.phase==='ready')
 assert.notEqual(first,a.manager.current)
 assert.equal(a.actions.length,2)
 assert.deepEqual(payload(a,2).spokenInOrder,[goal])
 assert.equal(payload(a,2).mode,'new')
 assert.equal(payload(a,2).task.recentClicks,undefined)
 assert.equal(payload(a,3).task.steps,1)
})
test('a look for an answer preserves progress without treating the search point as the next click',async t=>{
 const next='后面那个。'
 const a=make(t,n=>[click,ask,{lookback:'speech',continuePrevious:true,x:512,y:320},{action:'click',x:820,y:330},done][n-1]??done)
 a.turn.hooks.recall=()=>{}
 await a.begin()
 await until(a,()=>a.turn.phase==='ready')
 const prev=a.manager.current
 await nextSpeech(a,next)
 await until(a,()=>a.turn.phase==='ready')
 assert.equal(a.manager.current,prev)
 assert.deepEqual(a.actions.map(x=>x.x),[320,820])
 const after=payload(a,3)
 assert.deepEqual(after.spokenInOrder,[goal,next])
 assert.equal(after.task.steps,1)
 assert.deepEqual(after.recent[0].args,{lookback:'speech'})
})

import {TurnContext} from '../src/agent/turn-context.mjs'
const payload=(a,i)=>JSON.parse(a.requests[i].messages[1].content[0].text)
const ask={action:'ask',text:'你看到预期变化了吗？'}
async function until(a,condition){
 for(let i=0;i<120&&!condition();i++)await delay(10)
 assert.ok(condition(),a.logs.join(','))
}
async function nextSpeech(a,transcript){
 a.turn.resume()
 a.turn.audio(Buffer.alloc(3200))
 a.turn.image(await a.turn.hooks.capture())
 a.turn.finish()
 await until(a,()=>a.turn.phase==='committing')
 await a.ev('input_audio_buffer.committed',{item_id:'id2'})
 await a.ev('conversation.item.input_audio_transcription.completed',{item_id:'id2',transcript})
}
for(const copied of [true,false])test('fresh instruction after a question, actor echoes old goal='+copied,async t=>{
 const next='关闭从右往左第二个标签页。'
 const a=make(t,n=>[click,ask,{action:'click',x:713,y:19,...(copied?{goal,continuePrevious:false,answer:goal}:{})},done][n-1]??done)
 await a.begin()
 await until(a,()=>a.turn.phase==='ready')
 const prev=a.manager.current
 assert.equal(prev.status,'ask')
 await nextSpeech(a,next)
 await until(a,()=>a.turn.phase==='ready')
 assert.deepEqual(a.actions.map(i=>i.x),[320,713])
 assert.notEqual(a.manager.current,prev)
 assert.equal(a.manager.current.goal,next)
 assert.deepEqual(prev.contextMemory.spoken(),[])
 for(const i of [2,3]){
   assert.deepEqual(payload(a,i).spokenInOrder,[next])
   assert.ok(a.requests[i].tools.every(t=>!t.function.parameters.properties.goal))
 }
 assert.equal(payload(a,3).task.goal,next)
 assert.ok(!JSON.stringify(payload(a,3)).includes(goal))
 assert.equal(a.manager.current.status,'complete')
})
test('genuine answer to a question stays on the same job with steps intact',async t=>{
 const next='选第二个，保留原文件。'
 const a=make(t,n=>[click,ask,{action:'click',continuePrevious:true,x:712,y:328},done][n-1]??done)
 await a.begin()
 await until(a,()=>a.turn.phase==='ready')
 const prev=a.manager.current
 await nextSpeech(a,next)
 await until(a,()=>a.turn.phase==='ready')
 assert.equal(a.manager.current,prev)
 assert.equal(payload(a,2).mode,'question')
 assert.equal(payload(a,3).mode,'current')
 for(const [i,r] of a.requests.entries())for(const tool of r.tools){
    const f=tool.function,p=f.parameters
    assert.equal(!!p.properties.continuePrevious,i===2&&f.name!=='task_control')
    assert.ok(!p.properties.answer)
 }
 assert.equal(prev.steps,2)
 assert.equal(prev.goal,goal)
 assert.deepEqual(payload(a,3).spokenInOrder,[goal,next])
 assert.deepEqual(payload(a,3).task.work.changes,[next])
 assert.equal(payload(a,3).task.steps,2)
 assert.deepEqual(a.actions.map(a=>a.x),[320,712])
})
test('review rotation keeps actual speech even when an actor has copied a stale goal',async t=>{
 const a=make(t,n=>n===1?{...click,goal:'打开旧软件'}:done)
 a.turn.hooks.visualContext=()=>{}
 a.turn.hooks.recall=()=>{}
 a.turn.hooks.localEffect=async()=>'unchanged'
 await a.begin()
 await until(a,()=>a.logs.includes('rotation_start'))
 await a.ev('session.created');await a.ev('session.updated')
 await until(a,()=>a.requests.length>=3)
 const review=payload(a,2)
 assert.deepEqual(review.spokenInOrder,[goal])
 assert.equal(review.task.goal,goal)
 assert.equal(review.mode,'review')
 assert.equal(review.task.work.expected,undefined)
 assert.equal(review.task.recentClicks,undefined)
 assert.ok(!JSON.stringify(review).includes(done.evidence))
 assert.ok(review.task.work.observed.some(r=>r.action==='click'))
 assert.ok(!JSON.stringify(review).includes('打开旧软件'))
 assert.deepEqual(review.recent,[])
 assert.equal(a.actions.length,1)
})
for(const summarized of [true,false])test('real actor transfer preserves speech and receipts, answer supplied='+summarized,async t=>{
 const next='把刚才那个窗口最大化。'
 const a=make(t,n=>[click,ask,{action:'click',x:790,y:20,...(summarized?{answer:next}:{})},done][n-1]??done)
 await a.begin()
 await until(a,()=>a.turn.phase==='ready')
 const job=a.manager.current
 job.status='running'
 a.turn.end(null,true,'revision')
 const b=new QwenTurn('fake',a.turn.hooks,Socket,{manager:a.manager,workspaceId:'ws-fake',localEndpoint:true,request:a.request})
 t.after(()=>b.end())
 b.restore(job,[Buffer.alloc(3200)])
 const ev=(type,data={})=>b.receive(JSON.stringify({type,...data}))
 await ev('session.created');await ev('session.updated')
 await until(a,()=>b.phase==='committing')
 await ev('conversation.item.input_audio_transcription.completed',{item_id:'edit',transcript:next})
 await ev('input_audio_buffer.committed',{item_id:'edit'})
 await until(a,()=>a.requests.length>=4)
 for(const i of [2,3])assert.deepEqual(payload(a,i).spokenInOrder,[goal,next])
 assert.equal(payload(a,2).mode,'edit')
 assert.ok(a.requests[2].tools[1].function.parameters.properties.answer)
 assert.equal(payload(a,2).task.steps,1)
 assert.equal(payload(a,3).task.steps,2)
 assert.equal(payload(a,3).task.work.revision,summarized?1:0)
 assert.equal(a.dialogue.filter(d=>d.kind==='speech'&&d.text===next).length,1)
 assert.equal(a.actions.length,2)
})
test('speech bounded to initial and seven latest, disposed with the job',()=>{
 const m=new TurnContext()
 for(let i=0;i<15;i++)m.hear('speech '+i)
 assert.deepEqual(m.spoken(),[0,8,9,10,11,12,13,14].map(i=>'speech '+i))
 m.close();m.hear('late')
 assert.deepEqual(m.spoken(),[])
})
test('local timing summary and latest frame go to the same DeepSeek request',async t=>{
 const a=make(t,n=>n===1?click:done)
 const capture=a.turn.hooks.capture
 a.turn.hooks.capture=async()=>({...await capture(),feedbackWindow:{ms:720,status:'little_change',stable:640}})
 await a.begin()
 for(let i=0;i<60&&a.requests.length<2;i++)await delay(20)
 const c=a.requests[1].messages[1].content
 assert.equal(c.at(-1).image_url.url,'data:image/jpeg;base64,frame1')
 const receipt=JSON.parse(JSON.parse(c[0].text).recent.at(-1).receipt)
 assert.deepEqual(receipt.observation,{elapsedMs:720,quietMs:640,status:'little_change'})
 assert.ok(a.requests[1].tools.find(t=>t.function.name==='desktop_action').function.parameters.properties.onChange)
})

test('direct launch works at first request and keeps task, without clicking',async t=>{
 const a=make(t,n=>n===1?{targets:['计算器'],goal}:done)
 const launches=[]
 a.turn.hooks.launch=async name=>{launches.push(name);return {ok:true,handle:42,state:'active',target:name}}
 await a.begin()
 for(let i=0;i<60&&a.manager.current?.status!=='complete';i++)await delay(20)
 assert.deepEqual(launches,['计算器'])
 assert.equal(a.actions.length,0)
 assert.equal(a.requests.length,2)
 assert.equal(a.manager.current.status,'complete')
})
for(const [name,ids,returned] of [
 ['return to original',[98765671,42,42],true],
 ['different third window',[98765671,72685187,72685187],false],
 ['same window',[42,42,42],false]]){
 test('cross-window evidence only: '+name,async t=>{
  const a=make(t,n=>n===4?done:{...click,x:n===2?345:871,y:n===2?669:976})
  const capture=a.turn.hooks.capture
  a.turn.hooks.capture=async()=>({...await capture(),foreground:ids[a.actions.length-1]??42})
  await a.begin()
  for(let i=0;i<80&&a.manager.current?.status!=='complete';i++)await delay(20)
  assert.equal(a.actions.length,3,a.logs.join(','))
  assert.equal(a.manager.current?.status,'complete')
  const raw=a.requests[2].messages[1].content[0].text
  assert.ok(!raw.includes('98765671')&&!raw.includes('72685187'))
  assert.equal(!!JSON.parse(raw).task.receipts.at(-1).returnedToPriorWindow,returned)
 })
}

import {VisualTimeline} from '../src/main/visual-timeline.mjs'
import {selectContext} from '../src/main/visual-context.mjs'
import {VisionFeed} from '../src/main/vision-feed.mjs'
const sample=(frameId,t=frameId*50)=>({id:1,frameId,time:t,visualTime:t,foreground:42,visualGeneration:3,raw:{},scaleFactor:2,bounds:{width:1440,height:960,x:0,y:0}})
test('same-window event survives two zooms, not new action, missing pixels, expiry or window change',()=>{
 const timeline=new VisualTimeline(),owner={},feed=new VisionFeed(null,{timeline})
 feed.owner=owner
 timeline.scope=3
 timeline.bookmark={reference:548,ids:[536],id:536}
 const m=feed.memory
 m.generation=3
 m.scope={...sample(536),...sample(536).bounds}
 m.samples=[{frameId:536,at:26800,packet:Buffer.from('sample'),bytes:6}]
 assert.equal(feed.recall(owner,'event536',sample(568),sample(578)),undefined)
 timeline.advanceLook(m,sample(548),sample(558))
 timeline.advanceLook(m,sample(558),sample(568))
 assert.equal(feed.recall(owner,'event536',sample(568),sample(578)).frameId,536)
 assert.equal(feed.recall(owner,'event535',sample(568),sample(578)),undefined)
 assert.equal(feed.recall(owner,'event536',sample(569),sample(578)),undefined)
 assert.equal(feed.recall(owner,'event536',sample(568),{...sample(578),foreground:77}),undefined)
 assert.equal(feed.recall(owner,'event536',sample(568),sample(800)).frameId,536)
 assert.equal(feed.recall(owner,'event536',sample(568),sample(957)),undefined)
})
test('pair only for eligible same-window click, earlier event retained',()=>{
 const owner={},current=sample(548),feed={owner,latest:current,record:true,memory:{generation:3,maxAge:12000,samples:[{frameId:526,at:26300,packet:Buffer.from('past')}]},timeline:{bookmark:{reference:548,ids:[536]}}}
 const data={current,before:sample(532),reference:sample(516),action:{name:'click',x:228,y:19},grounding:'model',effect:'changed'}
 assert.equal(selectContext(feed,owner,data).kind,'landing')
 data.action.icon='cross'
 assert.equal(selectContext(feed,owner,data).kind,'pair')
 assert.equal(selectContext(feed,owner,{...data,before:{...data.before,foreground:67}}),undefined)
 assert.equal(selectContext(feed,owner,{...data,action:{...data.action,target:'密码'}}),undefined)
 feed.timeline.bookmark.ids=[526]
 assert.equal(selectContext(feed,owner,data).kind,'sequence')
})
for(const expiry of [false,true])test('history miss following a click, pair expired='+expiry,async t=>{
 const a=make(t,n=>n===1?click:n===2?{lookback:'event536'}:done)
 const h=a.turn.hooks
 let id=1
 h.capture=async()=>({...sample(id++,expiry&&id>3?16000:100*id),image:'fresh'+id})
 h.recall=()=>undefined
 h.visualContext=()=>({kind:'pair',previousId:1,image:'contrast',instruction:'before and after',count:2})
 await a.begin()
 for(let i=0;i<80&&a.manager.current?.status!=='complete';i++)await delay(20)
 assert.equal(a.actions.length,1)
 assert.equal(a.requests.length,3,a.logs.join(','))
 const c=a.requests[2].messages[1].content
 assert.equal(c.at(-1).type,'image_url')
 assert.equal(c.some(m=>m.image_url?.url.endsWith('contrast')),!expiry)
 assert.equal(a.logs.includes('pair_reused'),!expiry)
 assert.equal(JSON.parse(JSON.parse(c[0].text).recent.at(-1).receipt).ok,false)
})

import {ClickMemory} from '../src/agent/click-memory.mjs'
import {ALLOWED_KEYS,validateAction} from '../src/agent/action-validator.mjs'
import {createInputDriver} from '../src/native/windows-input.mjs'
test('recent clicks reach model including aim, sent, sampled cursor; nearby advisory does not block',async t=>{
 const a=make(t,n=>n<=2?{...click,x:300+n}:done)
 a.turn.hooks.act=async action=>{
   a.actions.push(action)
   return {sentPoint:{x:350,y:460},cursor:{x:351,y:461}}
 }
 a.turn.hooks.capture=async()=>({...sample(1+a.actions.length),image:'test-image-'+a.actions.length})
 a.turn.hooks.localEffect=async()=>'unchanged'
 await a.begin()
 for(let i=0;i<80&&a.manager.current?.status!=='complete';i++)await delay(20)
 assert.equal(a.actions.length,2)
 const rows=JSON.parse(a.requests[2].messages[1].content[0].text).task.recentClicks
 assert.equal(rows.length,2)
 assert.deepEqual(rows[0].aim,[301,455])
 assert.deepEqual(rows[0].dispatched,[243,480])
 assert.deepEqual(rows[0].cursor,[244,481])
 assert.deepEqual(rows[1].nearby,[1])
 assert.equal(rows[1].local,'unchanged')
 assert.ok(!JSON.stringify(rows).includes('test-image'))
 assert.ok(a.logs.includes('nearby_click'))
})
test('click history limited to 6, expires, never crosses task revision, display, scroll or foreground',()=>{
 const f=sample(1),m=new ClickMemory()
 const enter=n=>m.record({before:f,requestId:n,issuedAt:1000+n}, {name:'click',x:100,y:200},f,0,'changed')
 for(let n=1;n<=9;n++)enter(n)
 const list=m.view(f,0,1040)
 assert.equal(list.length,6)
 assert.deepEqual(list.at(-1).nearby,[4,5,6,7,8])
 assert.equal(m.view(f,0,22000),undefined)
 for(const [frame,rev] of [[f,1],[{...f,foreground:1},0],[{...f,id:9},0],[{...f,visualGeneration:4},0]]){
    enter(1);assert.equal(m.view(frame,rev,1090),undefined)
    assert.equal(m.view(f,0,1090),undefined)
 }
 enter(1);m.record({before:f,requestId:2,issuedAt:1020},{name:'scroll'},f,0,'changed')
 assert.equal(m.view(f,0,1021),undefined)
})
test('reserved ESC cannot be injected, model can recover with a different action',async t=>{
 assert.ok(!ALLOWED_KEYS.includes('ESC'))
 assert.ok(!validateAction({name:'key',key:'esc'},sample(1).bounds).ok)
 const packets=[]
 const d=createInputDriver({foreground:()=>42,send:n=>{packets.push(n);return n}},42)
 assert.throws(()=>d.key('esc'))
 assert.equal(packets.length,0)
 d.key('ENTER')
 assert.deepEqual(packets,[2])
 const a=make(t,n=>n===1?{goal,action:'key',key:'ESC'}:n===2?click:done)
 await a.begin()
 for(let i=0;i<80&&a.manager.current?.status!=='complete';i++)await delay(20)
 assert.deepEqual(a.actions.map(x=>x.name),['click'])
 assert.equal(a.manager.current.status,'complete')
})
