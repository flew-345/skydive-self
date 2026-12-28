import test from 'node:test'
import {selectContext} from '../src/main/visual-context.mjs'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {analyze} from '../src/main/history-evidence.mjs'
import {compare} from '../src/native/visual-evidence.cjs'
import {VisionFeed} from '../src/main/vision-feed.mjs'
import {VisualTimeline} from '../src/main/visual-timeline.mjs'
import {transition} from '../src/main/temporal-note.mjs'

function frame(id,shade=0,foreground=4){
  const image={getSize:()=>({width:240,height:160}),toJPEG:()=>Buffer.from([shade]),
    resize:()=>image,toBitmap:()=>Buffer.alloc(240*160*4,shade),isEmpty:()=>false}
  return {id:7,foreground,scaleFactor:1,bounds:{width:360,height:240},frameId:id,time:100*id,
    visualTime:100*id,preview:image,sample:Buffer.alloc(160*90*4,shade)}
}
function setup(t,opts={}){
  class Mock extends EventEmitter{postMessage(){} terminate(){}}
  const timeline=new VisualTimeline({openWorker:()=>new Mock(),transitions:true,...opts})
  const feed=new VisionFeed(()=>{throw Error('unexpected capture')},{timeline,memory:{packed:true},evidence:()=>{}})
  const owner={log(){}}
  feed.start(owner);clearTimeout(feed.timer)
  t.after(()=>feed.stop())
  const add=(...args)=>{const f=frame(...args);feed.remember(f);return f}
  return {timeline,feed,m:feed.memory,owner,add}
}
test('a wait may bridge exactly two retained transitions without changing recall scope',t=>{
  const {timeline,feed,m,owner,add}=setup(t)
  owner.task={work:{revision:4}}
  feed.record=true
  const a=add(1);add(2,90);const b=add(3,90)
  assert(timeline.take(m,a,b,4))
  const ref=add(4,90);add(5,230);const c=add(6,230)
  assert(timeline.take(m,ref,c,4))
  const data={reference:ref,before:ref,current:c,action:{name:'wait'}}
  const ids=(d=data)=>selectContext(feed,owner,d)?.frames?.map(s=>s.frameId)
  assert.deepEqual(ids(),[1,4])
  assert.deepEqual(timeline.bookmark.ids,[4])
  assert.equal(timeline.offered,null)
  assert.deepEqual(ids({...data,action:{name:'click',x:50,y:60}}),[4])
  assert.deepEqual(ids({...data,drift:'target'}),[4])
  assert.equal(ids({...data,current:{...c,foreground:3}}),undefined)
  assert.equal(ids({...data,action:{name:'wait',target:'密码'}}),undefined)
  const [first]=timeline.index
  first.revision=3;assert.deepEqual(ids(),[4]);first.revision=4
  first.kind='single';assert.deepEqual(ids(),[4]);first.kind='beforeChange'
  first.at++;assert.deepEqual(ids(),[4]);first.at--
  const image=m.samples[0]
  m.samples[0]={...image,packet:m.samples.at(-1).packet};assert.deepEqual(ids(),[4])
  m.samples[0]={...image,packet:m.samples.find(s=>s.frameId===4).packet};assert.deepEqual(ids(),[4])
  m.samples[0]=image
  timeline.index.push({id:2,at:200,kind:'beforeChange',revision:4})
  assert.deepEqual(ids(),[4])
  timeline.index.pop()
  m.samples.shift();assert.deepEqual(ids(),[4])
  assert.deepEqual(timeline.available(m,c,4).map(e=>e.lookback),['event4'])
})

test('broad changes omit stale landing crops but preserve explicit comparison and narrow detail',()=>{
  const owner={},before=frame(1),current=frame(2,160)
  Object.assign(before,{visualGeneration:1,raw:{}})
  Object.assign(current,{visualGeneration:1,raw:{}})
  const feed={memory:{generation:1,maxAge:15000,samples:[]},owner,record:true,latest:current}
  const data={before,reference:before,current,effect:'changed',grounding:'model',action:{name:'click',x:300,y:350}}
  assert.equal(selectContext(feed,owner,data),undefined)
  assert.equal(selectContext(feed,owner,{...data,action:{...data.action,icon:'circle'}}).kind,'pair')
  current.sample.fill(0);current.sample.fill(255,0,128)
  assert.equal(selectContext(feed,owner,data).kind,'landing')
  assert.equal(selectContext(feed,owner,{...data,effect:'unchanged'}).kind,'detail')
})

test('a sustained change presents the last pre-change frame even if the worker is busy',t=>{
  const {timeline,feed,m,owner,add}=setup(t)
  const a=add(1);add(2);add(3,180);const b=add(4,180)
  assert.match(timeline.take(m,a,b),/event2/)
  assert.equal(feed.recall(owner,'event2',b,b).frameId,2)
  assert(!feed.recall(owner,'event1',b,b))
  assert(!timeline.take(m,a,b))
  const c=add(5,180)
  assert(!feed.recall(owner,'event2',c,c))
  assert(!timeline.take(m,b,c))
})
test('an ordinary single feedback delta, animation, and a missing neighbouring frame do not fabricate a transition',t=>{
  const {timeline,m,add}=setup(t)
  const a=add(1),b=add(2,80)
  assert(!timeline.take(m,a,b))
  const c=add(3,150)
  assert(!transition(m.samples,a,c))
  const d=add(4,150)
  m.samples.splice(1,1)
  assert(!transition(m.samples,a,d))
})
test('pre-dispatch change and transient keep distinct references, no input callback',t=>{
  const {timeline,feed,m,owner,add}=setup(t)
  const a=add(1);add(2);const b=add(3,230),c=add(4,230)
  const click=Object.freeze({x:510,y:420})
  assert.equal(timeline.compare(m,a,b,click,12),undefined)
  timeline.pendingEvents.push({start:1,peak:2,end:3,at:200,until:300,x:40,y:40,stable:true})
  const note=timeline.take(m,a,c)
  assert.match(note,/event1/);assert.match(note,/lookback="event"/)
  assert.equal(feed.recall(owner,'event',c,c).frameId,2)
  assert.equal(feed.recall(owner,'event1',c,c).frameId,1)
  assert.deepEqual(click,{x:510,y:420})
})
test('both quiet options prevent unsolicited transition notes',t=>{
  for(const opts of [{notify:false},{transitions:false}]){
    const {timeline,m,add}=setup(t,opts)
    const a=add(1),b=add(2,180),c=add(3,180)
    timeline.compare(m,a,b,{x:5,y:10},4)
    assert(!timeline.take(m,a,c))
  }
})
test('reference and immediately repeated reads are exact, scoped to the decision and never retain images',t=>{
  const {feed,owner,m,add}=setup(t)
  const a=add(1),b=add(2,100),c=add(3,120)
  assert(!feed.recall(owner,'same',a,b))
  assert.equal(feed.recall(owner,'reference',a,b).frameId,1)
  assert.deepEqual(feed.lastRead,{on:2,id:1})
  assert.equal(feed.recall(owner,'same',b,c).frameId,1)
  assert.equal(m.evidencePair(3,c).before.frameId,2)
  m.samples.splice(1,1)
  assert.equal(m.evidencePair(3,c).before,undefined)
  m.samples.shift()
  assert(!feed.recall(owner,'same',c,c))
  const switched=add(4,120,5)
  assert(!feed.recall(owner,'reference',a,switched))
  assert(!m.evidencePair(1,switched))
})
test('identical queued copies can point to a recent prior view, but gaps and failed previews break the chain',t=>{
  const {feed,m,add}=setup(t)
  add(1);add(2,150);const c=add(3,150)
  assert.equal(m.evidencePair(3,c).before.frameId,1)
  const failed=frame(4)
  failed.preview.toJPEG=()=>{throw Error('broken')}
  feed.remember(failed)
  const d=add(5,101)
  assert(!m.evidencePair(5,d).before)
  const e=add(15,51)
  assert(!m.evidencePair(15,e).before)
})
test('window change during analysis cancels in-flight work and prevents stale material',async t=>{
  const {feed,owner,add}=setup(t)
  const a=add(1),b=add(2,140)
  const past=feed.recall(owner,'reference',a,b)
  feed.evidence=(_p,_c,_q,signal)=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve({image:'stale'})))
  const result=feed.compareHistory(owner,past,b,{x:10,y:10})
  add(3,170,9)
  assert.deepEqual(await result,{expired:true})
  assert(!feed.lastRead)
})
test('sampling continues during comparison and the last view remains the live reference',async t=>{
  const {feed,owner,add}=setup(t)
  const a=add(1),b=add(2,150)
  let done
  feed.evidence=()=>new Promise(resolve=>{done=resolve})
  const pending=feed.compareHistory(owner,feed.recall(owner,'reference',a,b),b,{x:100,y:200})
  const c=add(3,220)
  done({image:'local'})
  const r=await pending
  assert.equal(r.latest,c);assert.equal(r.deltaMs,100);assert.equal(r.detail.image,'local')
  assert.equal(feed.recall(owner,'same',c,c).frameId,1)
})
test('a timeout, broken worker and cancellation return no comparison',async()=>{
  let stopped=0
  class Slow extends EventEmitter{postMessage(){} terminate(){stopped++}}
  const opt={start:()=>new Slow(),budget:8},ctl=new AbortController()
  assert(!await analyze({},ctl.signal,opt))
  assert(!await analyze({},ctl.signal,{start:()=>{throw Error('simulated')}}))
  const p=analyze({},ctl.signal,opt);ctl.abort()
  assert(!await p);assert.equal(stopped,2)
})
test('flat and boundary samples offer no invented object or operation',()=>{
  const g=new Uint8Array(96*64).fill(104)
  for(const x of [0,500,1000]){
    const r=compare({w:96,h:64,pw:96,ph:64,current:g,history:g,previous:g,archive:g,x,y:0})
    assert.equal(r.options.length,0);assert(!r.motion);assert(!('action'in r))
  }
})
test('two identical visible copies keep alternative views and explicit ambiguity',()=>{
  // The same local detail and distant texture appear in both copies.
  const w=440,h=260,a=new Uint8Array(w*h).fill(96),b=a.slice()
  let seed=11
  for(const cx of [80,207])for(let v=-12;v<=12;v++)for(let u=-12;u<=12;u++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    const i=(v+130)*w+cx+u
    a[i]=b[i-80*w]=b[i+80*w]=seed>>>24
  }
  const r=compare({w,h,pw:w,ph:h,current:b,history:a,archive:a,x:472,y:500})
  assert.equal(r.ambiguous,true)
  assert.deepEqual(r.options.map(o=>o.p[1]).sort((a,b)=>a-b),[50,210])
  assert(!('action' in r))
})
