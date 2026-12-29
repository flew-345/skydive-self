import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import {VisualTimeline} from '../src/main/visual-timeline.mjs'
import {VisionFeed} from '../src/main/vision-feed.mjs'
import {Sequence,bands,shift} from '../src/native/temporal.cjs'
import {overlay,temporal,spatial} from './visual-fixtures.cjs'

function packet(i,fg=5,mode='plain'){
  const raw=overlay(31,mode,i)
  const bitmap=Buffer.alloc(240*160*4)
  for(let j=0;j<raw.length;j++)bitmap.writeUInt32LE((0xff000000+raw[j]*65793)>>>0,j*4)
  const preview={resize:()=>preview,isEmpty:()=>false,getSize:()=>({width:240,height:160}),
    toJPEG:()=>Buffer.from('test-'+i),toBitmap:()=>bitmap}
  return Object.defineProperty({time:i*180+1000,frameId:i+1,foreground:fg,id:17,scaleFactor:1,bounds:{x:0,y:0,width:1440,height:960},
    pixelSize:{width:1440,height:960},sample:Buffer.alloc(160*90*4),preview},'raw',{get(){throw Error('full frame must remain lazy')}})
}
function start(t,opts={}){
  const timeline=new VisualTimeline(opts)
  const feed=new VisionFeed(()=>{}, {memory:{packed:true},timeline})
  const log=[],owner={log:(event,data)=>log.push({event,...data})}
  feed.start(owner)
  clearTimeout(feed.timer)
  t.after(()=>feed.stop())
  return {feed,m:feed.memory,tl:timeline,owner,log}
}
async function flush(tl){
  for(let i=0;i<500&&(tl.running||tl.pending);i++)await sleep(5)
  assert.equal(tl.running,null)
  assert.equal(tl.stats.analysisErrors,0)
}
test('worker remembers a transient exactly once and the bookmark cannot address a different frame',async t=>{
  const {feed,m,tl,owner,log}=start(t)
  const ref=packet(0)
  let current
  for(let i=0;i<8;i++){
    current=i?packet(i):ref
    feed.remember(current)
    await flush(tl)
  }
  assert.equal(tl.stats.analysisFrames,8)
  assert.equal(feed.recall(owner,'event',current,current),undefined)
  const note=tl.take(m,ref,current)
  assert.match(note,/lookback="event"/)
  assert.equal(tl.take(m,ref,current),undefined)
  assert.equal(feed.recall(owner,'event',ref,current),undefined)
  assert.equal(feed.recall({},'event',current,current),undefined)
  const hit=feed.recall(owner,'event',current,current)
  assert.equal(hit.source,'event')
  assert.equal(Buffer.from(hit.image,'base64').toString(),'test-3')
  assert.equal(hit.frameId,4)
  const click=Object.freeze({x:501,y:521,name:'click'})
  assert.equal(tl.compare(m,ref,current,click,17),undefined)
  await flush(tl)
  assert.ok(log.some(r=>r.event==='visual_shadow'&&r.clickId===17))
  assert.doesNotMatch(JSON.stringify(log),/test-|bitmap|image|foreground|lookback/)
  assert.equal(feed.recall(owner,'event',current,{...current,time:15000}),undefined)
  feed.remember(packet(9,6))
  assert.equal(feed.recall(owner,'event',current,feed.latest),undefined)
  assert.equal(tl.bookmark,null)
  feed.stop()
  assert.equal(tl.worker,null)
  assert.equal(tl.log,null)
})
test('no event resurrects a trimmed preview, crosses focus or travels to a newer decision',async t=>{
  const {feed,m,tl,owner}=start(t)
  const f=packet(0)
  feed.remember(f)
  await flush(tl)
  const last=packet(7)
  feed.remember(last)
  await flush(tl)
  const e={start:1,peak:2,end:7,stable:true,at:1180,until:2040,x:100,y:50}
  tl.pendingEvents.push(e)
  assert.equal(tl.take(m,f,last),undefined)
  assert.equal(feed.recall(owner,'event',last,last),undefined)
  // Make a valid intermediate frame available after the missing-frame case.
  m.samples.splice(1,0,{frameId:2,at:1180,bytes:1})
  tl.pendingEvents.push(e)
  assert.equal(tl.take(m,f,{...last,foreground:72}),undefined)
  assert.ok(tl.take(m,f,last))
  assert.equal(feed.recall(owner,'event',{...last,frameId:9},last),undefined)
  assert.equal(feed.recall(owner,'event',last,{...last,visualGeneration:1e5}),undefined)
})
test('only the newest pending preview survives backlog, while playback keeps every sample',t=>{
  class Slow extends EventEmitter{
    messages=[]
    postMessage(m){this.messages.push(m)}
    terminate(){this.dead=true}
  }
  const {feed,m,tl,owner,log}=start(t,{openWorker:()=>new Slow()})
  const f=packet(0)
  feed.remember(f)
  const w=tl.worker
  for(let i=1;i<8;i++)feed.remember(packet(i))
  assert.equal(m.samples.length,8)
  assert.equal(tl.stats.analysisSkipped,6)
  assert.deepEqual(w.messages.map(m=>m.id),[1])
  w.emit('message',{elapsed:2})
  assert.deepEqual(w.messages.map(m=>m.id),[1,8])
  assert.ok(feed.recall(owner,'speech',f,feed.latest)===undefined)
  assert.ok(feed.recall(owner,.72,feed.latest,feed.latest))
  feed.remember(packet(8,11))
  assert.ok(w.dead)
  w.emit('message',{event:{stable:true},elapsed:100})
  w.emit('error',Error('late'))
  assert.deepEqual(tl.pendingEvents,[])
  assert.equal(log.length,0)
})
test('worker initialization failure leaves history usable and does not retry per frame',t=>{
  let calls=0
  const {feed,tl,owner}=start(t,{openWorker:()=>{calls++;throw Error('bad image')}})
  for(let i=0;i<4;i++)feed.remember(packet(i))
  assert.equal(tl.stats.analysisErrors,1)
  assert.equal(calls,1)
  assert.equal(feed.recall(owner,.18,feed.latest,feed.latest).frameId,3)
})
test('static, scrolling, animated, persistent, alternating and one-frame changes send no stable cue',()=>{
  for(const mode of ['flash','move','video','persist','global','blink','repeat','noise'])
    assert.equal(temporal(36,mode).some(e=>e.stable),false,mode)
  assert.equal(temporal(36,'plain')[0].stable,true)
})
test('scroll hints are ambiguous for periodic or independently scrolling columns',()=>{
  for(const mode of ['periodic','two','half','clean']){
    const [a,b]=spatial(23,mode,1)
    assert.equal(shift(bands(a.gray,b.gray)),mode==='clean'?-b.offset:null)
  }
})
test('the worker bounds retention, rejects reverse time and never extrapolates across missing endpoints',()=>{
  const s=new Sequence(),gray=new Uint8Array(240*160)
  for(let i=0;i<310;i++)s.append({gray,id:i,at:i*48})
  assert.equal(s.frames.length,144)
  assert.equal(s.query({from:1,to:309,x:20,y:60}).method,'gap')
  assert.throws(()=>s.append({id:310,at:2,gray}),/order/)
  s.append({id:312,at:30000,gray})
  assert.equal(s.frames.length,1)
})

test('no notices in shadow mode and no notification crosses a decision boundary',async t=>{
  for(const muted of [false,true]){
    const {feed,tl,m,owner}=start(t,{notify:!muted})
    const list=[]
    for(let i=0;i<8;i++){
      const f=packet(i)
      list.push(f);feed.remember(f);await flush(tl)
    }
    assert.equal(tl.stats.transientCount,1)
    assert.equal(tl.take(m,muted?list[0]:list[4],list[7]),undefined)
    assert.equal(tl.stats.noticeCount,0)
    assert.equal(feed.recall(owner,'event',list[7],list[7]),undefined)
    feed.stop()
  }
})
test('a failed preview and a gap cannot invent an event, even when a nearby sample survives',async t=>{
  const {feed,tl,m,owner}=start(t)
  const frames=[]
  for(let i=0;i<8;i++){
    const f=packet(i)
    frames.push(f);feed.remember(f);await flush(tl)
  }
  assert.ok(tl.take(m,frames[0],frames[7]))
  m.samples=m.samples.filter(s=>s.frameId!==tl.bookmark.id)
  assert.equal(feed.recall(owner,'event',frames[7],frames[7]),undefined)
  assert.ok(feed.recall(owner,.72,frames[7],frames[7]))
  const seq=new Sequence()
  for(const [i,at] of [0,100,200,400,1200,1400,1600].entries()){
    const e=seq.append({id:i,at,gray:overlay(31,'plain',i)})
    assert.ok(!e.event?.stable)
  }
})
