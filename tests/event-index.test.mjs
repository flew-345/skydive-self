import test from 'node:test'
import assert from 'node:assert/strict'
import {VisualTimeline} from '../src/main/visual-timeline.mjs'
import {VisionFeed} from '../src/main/vision-feed.mjs'
import {VisionCadence} from '../src/main/vision-cadence.mjs'
import {Sequence} from '../src/native/temporal.cjs'
import {selectContext} from '../src/main/visual-context.mjs'
import {box,list,spatial} from './visual-fixtures.cjs'
function simulate(groups,opts={},start=1,stop=16){
  const tl=new VisualTimeline(opts),owner={}
  const feed=new VisionFeed(null,{timeline:tl,memory:{packed:true}})
  const m=feed.memory,frames=[],seq=new Sequence()
  feed.owner=owner
  const base=list(3452)
  for(let idx=1;idx<=16;idx++){
    const gray=base.slice()
    for(const [x,from,until] of groups)if(from<=idx&&idx<=until)box(gray,x,60,30,34,58)
    const at=1000+idx*130
    const image={resize:()=>image,getSize:()=>({width:240,height:160}),isEmpty:()=>false,
      toJPEG:()=>Buffer.from('test'+idx)}
    const frame={id:11,foreground:9,scaleFactor:1,time:at,frameId:idx,visualGeneration:m.generation,
      bounds:{x:0,y:0,width:1440,height:900},preview:image}
    m.remember(frame);frames.push(frame)
    tl.scope=m.generation;tl.running={kind:'frame'}
    tl.reply({...seq.append({id:idx,at,gray},false),elapsed:0})
  }
  const current=frames[stop-1]
  const note=tl.take(m,frames[start-1],current)
  return {frames,feed,m,tl,owner,note,read:(key,ref=current,latest=ref)=>feed.recall(owner,key,ref,latest)}
}
test('three references are cropped to one decision and can only address their own full image',()=>{
  const {note,tl,read,m,frames}=simulate([[12,3,5],[96,7,9],[183,11,13]])
  assert.match(note,/event4.*左侧.*event8.*中央.*event12.*右侧/)
  assert.equal(tl.stats.listedCount,3)
  assert.equal(tl.stats.noticeCount,1)
  for(const i of [4,8,12]){
    const hit=read('event'+i)
    assert.equal(hit.frameId,i)
    assert.equal(Buffer.from(hit.image,'base64').toString(),'test'+i)
    assert.equal(hit.source,'event')
  }
  for(const key of ['event','event0','event04','event5','event12x','event-1','EVENT8','event4\n',null,{}])assert.equal(read(key),undefined)
  assert.equal(tl.take(m,frames[0],frames.at(-1)),undefined)
  assert.equal(read('event4',frames[14]),undefined)
  assert.equal(read('event4',frames.at(-1),{...frames.at(-1),foreground:11}),undefined)
  m.samples=m.samples.filter(s=>s.frameId!==4)
  assert.equal(read('event4'),undefined)
  assert.equal(read('event8').frameId,8)
  m.clear()
  assert.equal(read('event8'),undefined)
})
test('same reference image shared by simultaneous regions, one image per inspect',()=>{
  const {note,tl,read}=simulate([[10,4,6],[185,4,6]])
  assert.match(note,/左侧.*右侧/)
  assert.deepEqual(tl.bookmark.ids,[5])
  assert.equal(read('event5').frameId,5)
})
test('weak observations are described as such and cannot push out three supported ones',()=>{
  const weak=simulate([[12,4,4]],{weak:true})
  assert.match(weak.note,/仅一帧，未确认/)
  assert.equal(weak.read('event4').frameId,4)
  assert.equal(weak.tl.stats.singleCount,1)
  assert.equal(simulate([[12,4,4]]).note,undefined)
  const a=simulate([[10,2,3],[100,5,6],[180,8,9],[38,12,12]],{weak:true})
  assert.equal(a.tl.stats.listedCount,3)
  assert.equal(a.read('event12'),undefined)
  assert.doesNotMatch(a.note,/未确认/)
  assert.equal(simulate([[10,2,2],[10,4,4],[10,6,6]],{weak:true}).note,undefined)
})
test('a pending future peak cannot hide earlier evidence or leak before observation',()=>{
  const {note,tl,m,frames,read}=simulate([[10,2,4],[182,10,12]],{},1,8)
  assert.match(note,/左侧/)
  assert.equal(read('event').frameId,3)
  assert.equal(read('event11'),undefined)
  assert.match(tl.take(m,frames[7],frames[15]),/右侧/)
  assert.equal(read('event3',frames[15]),undefined)
  assert.equal(read('event',frames[15]).frameId,11)
})
test('metadata is bounded, carries no pixels and reset drops all references',()=>{
  const t=new VisualTimeline()
  for(let i=0;i<800;i++){
    t.running={kind:'frame'}
    t.reply({elapsed:1,event:{peak:i+1,start:i,end:i+2,at:i*6,until:i*6+3,stable:true,x:8,y:12}})
  }
  assert.equal(t.pendingEvents.length,144)
  assert.equal(t.stats.evictedCount,656)
  t.reset()
  assert.equal(t.pendingEvents.length,0)
  assert.equal(t.bookmark,null)
})
test('only re-offered exact frames remain addressable in the same task revision',()=>{
  const {tl,m,frames,read,owner}=simulate([[10,2,4],[182,10,12]],{},1,1)
  owner.task={work:{revision:1}}
  tl.take(m,frames[0],frames[7],1)
  assert.deepEqual(tl.available(m,frames[7],1).map(x=>x.lookback),['event3'])
  assert.equal(read('event3',frames[15]),undefined)
  tl.take(m,frames[7],frames[15],1)
  const events=tl.available(m,frames[15],1)
  assert.deepEqual(events.map(x=>x.lookback),['event3','event11'])
  assert.ok(events[0].ageMs>events[1].ageMs)
  const currentRead=key=>read(key,frames[15])
  assert.equal(currentRead('event3').frameId,3)
  assert.equal(currentRead('event').frameId,11)
  assert.equal(currentRead('event4'),undefined)
  m.samples=m.samples.filter(s=>s.frameId!==3)
  assert.equal(currentRead('event3'),undefined)
  assert.deepEqual(tl.available(m,frames[15],1).map(x=>x.lookback),['event11'])
  owner.task.work.revision++
  assert.equal(tl.available(m,frames[15],2),undefined)
  assert.equal(currentRead('event11'),undefined)
  assert.equal(currentRead('event'),undefined)
  tl.reset()
  assert.deepEqual(tl.index,[])
})
test('a measured intermediate view may supplement history but cannot replace a live screen or missing sample',()=>{
  const {tl,m,frames,feed,owner}=simulate([[10,2,4]],{},1,16)
  feed.record=true
  feed.history.push({frame:frames[15]})
  const data={reference:frames[0],before:frames[1],current:frames[15],action:{name:'wait'}}
  const ids=()=>selectContext(feed,owner,data)?.frames?.map(f=>f.frameId)
  assert.equal(tl.bookmark.ends.length,1)
  const end=tl.bookmark.ends[0]
  assert.deepEqual(ids(),[3,end])
  assert.equal(selectContext(feed,owner,{...data,action:{name:'wait',target:'password'}}),undefined)
  m.samples=m.samples.filter(s=>s.frameId!==end)
  assert.deepEqual(ids(),[3])
  m.samples=m.samples.filter(s=>s.frameId!==3)
  assert.equal(ids(),undefined)
})
test('adaptive local cadence decays after motion and backs off on backlog or slow capture',()=>{
  const c=new VisionCadence()
  assert.equal(c.delay(null,0),undefined)
  const hot=c.delay({nativeCapture:true,change:.2,captureMs:30},1)
  assert.equal(c.delay(null,80),hot)
  assert.ok(c.delay(null,90,true)>hot)
  assert.ok(c.delay(null,400)>hot)
  assert.ok(c.delay({nativeCapture:true,change:.8,captureMs:98},450)>100)
  assert.equal(c.delay({nativeCapture:false,captureRoute:'fallback'},480),undefined)
  assert.equal(c.delay(null,500),undefined)
})

test('two panes can scroll opposite ways, a gap or repeated texture provides no continuous offset',()=>{
  function track(mode,at=390){
    const mem=new Sequence()
    spatial(899,mode,3).forEach((f,i)=>mem.append({id:i,at:i===3?at:i*130,gray:f.gray}))
    return x=>mem.query({from:0,to:3,x,y:500})
  }
  const two=track('two')
  assert.equal(two(250).motionY,30)
  assert.equal(two(750).motionY,-30)
  assert.equal(two(750).disagreement,0)
  assert.equal(two(750).spanMs,390)
  assert.equal(track('periodic')(250).motionY,undefined)
  assert.equal(track('clean',1000)(250).motionY,undefined)
})
test('muted analysis gives no tool note or accessible alias',()=>{
  const {note,read,tl}=simulate([[12,3,5],[96,7,9],[183,11,13]],{notify:false,weak:true})
  assert.equal(note,undefined)
  assert.equal(tl.stats.listedCount,0)
  for(const id of ['event','event4','event8','event12'])assert.equal(read(id),undefined)
})

test('class-free diagnostic consumes pixels only after a sent click, emits numbers and keeps no input handle',async t=>{
  const events=[],owner={log:(e,d)=>events.push([e,d])}
  const timeline=new VisualTimeline({centers:true})
  const feed=new VisionFeed(null,{memory:{packed:true},timeline})
  feed.owner=owner
  t.after(()=>feed.stop())
  let crops=0
  const buf=Buffer.alloc(64*64*4,242)
  for(let i=0;i<4096;i++)if(Math.hypot(i%64-38,(i>>6)-29)<9)buf.writeUInt32LE(0xff343434,i*4)
  const raw={getSize:()=>({width:1440,height:900}),crop:()=>{crops++;return {toBitmap:()=>buf}}}
  const preview={resize:()=>preview,getSize:()=>({width:240,height:160}),isEmpty:()=>false,toJPEG:()=>Buffer.from('synthetic'),
    toBitmap:()=>Buffer.alloc(240*160*4)}
  const a={id:1,frameId:1,time:100,foreground:17,scaleFactor:1,bounds:{x:0,y:0,width:1440,height:900},preview,raw}
  const b={...a,frameId:2,time:200}
  const flush=async()=>{
    await new Promise(r=>setImmediate(r))
    for(let i=0;i<400&&(timeline.running||timeline.pending);i++)await new Promise(r=>setTimeout(r,5))
    assert.equal(timeline.running,null)
  }
  feed.remember(a);feed.remember(b);await flush()
  const result=Object.freeze({status:'sent',model:[500,500]})
  timeline.afterClick(feed.memory,a,b,{...result,status:'cancelled'},3)
  timeline.afterClick(feed.memory,a,{...b,foreground:4},result,4)
  await flush()
  assert.equal(crops,0)
  timeline.afterClick(feed.memory,a,b,result,5)
  assert.equal(crops,0)
  await flush()
  assert.equal(crops,2)
  const rows=events.filter(([e])=>e==='visual_center').map(([,d])=>d)
  assert.deepEqual(rows.map(d=>d.kind),['reference','recent'])
  for(const d of rows){
    assert.ok(d.matched&&d.offsetX>2&&d.offsetX<10&&d.clickId===5)
    assert.equal(Object.values(d).some(v=>typeof v==='object'),false)
  }
  timeline.afterClick(feed.memory,a,b,result,6)
  feed.stop()
  await flush()
  assert.equal(crops,2)
})
