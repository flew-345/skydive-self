import test from 'node:test'
import assert from 'node:assert/strict'
import {VisionFeed} from '../src/main/vision-feed.mjs'
import {VisualMemory} from '../src/main/visual-memory.mjs'
import {SpeechGate} from '../src/agent/speech-gate.mjs'

function frame(time,foreground=7,encoded=[]){
  const size={width:2880,height:1920}
  return {time,frameId:time,foreground,id:1,scaleFactor:2,bounds:{width:1440,height:960},
    raw:{getSize:()=>size,resize:({width,height})=>({
      getSize:()=>({width,height}),isEmpty:()=>false,
      toJPEG(){encoded.push(time);return Buffer.from('thumb-'+time)}
    })}}
}

test('speech marker timestamps confirmation before IPC and does not use the silence prebuffer',()=>{
  const events=[]
  const gate=new SpeechGate({begin:at=>events.push(at),audio(){},finish(){}})
  for(let i=0;i<9;i++)gate.push(null,0)
  gate.push(null,.1)
  assert.equal(events.length,0)
  const start=Date.now()
  gate.push(null,.1)
  assert.ok(events[0]>=start && events[0]<=Date.now())
})

test('a recalled sample is a detached read-only preview, with no live input properties',()=>{
  const m=new VisualMemory(),encoded=[]
  m.start(1050)
  const first=frame(1010,7,encoded),second=frame(1170,7,encoded),now=frame(2000,7,encoded)
  for(const f of [first,second,now])m.remember(f)
  assert.deepEqual(encoded,[])
  assert.equal(m.used,480*320*4*3)
  const result=m.recall('speech',second,now)
  assert.deepEqual(result,{source:'speech',frameId:1010,ageMs:990,offsetMs:-40,
    image:Buffer.from('thumb-1010').toString('base64')})
  assert.deepEqual(encoded,[1010])
  assert.equal(JSON.stringify(m.samples).includes('image'),false)
  assert.equal(JSON.stringify(m.stats()).includes('thumb'),false)
  assert.equal(m.recall('0.16',second,now).frameId,1010)
  for(const request of [-1,16,null,[],{},'1s','',NaN,Infinity,'0x1','early','-0.2'])
    assert.equal(m.recall(request,second,now),undefined)
})

test('history queries use decision time, never a frame from later in the response',()=>{
  const m=new VisualMemory()
  const a=frame(1000),b=frame(1900),current=frame(2700)
  for(const f of [a,b,current])m.remember(f)
  assert.equal(m.recall('0.9',b,current).frameId,1000)
  assert.equal(m.recall(0,frame(1820),current),undefined)
  assert.equal(m.recall('speech',b,current),undefined)
  assert.equal(m.recall(1,b,frame(2900,8)),undefined)
  assert.equal(m.recall(1,current,b),undefined)
})

test('history eviction and the separate onset image share one byte budget at high cadence',()=>{
  const m=new VisualMemory()
  m.start(0)
  for(let at=0;at<=30000;at+=50){
    m.remember(frame(at))
    assert.ok(m.used<=40*1024*1024)
    assert.ok(m.samples.length<=96)
    assert.equal(m.samples.at(-1).at,at)
    assert.ok(m.stats().historySpan<=21000)
  }
  const now=frame(30000)
  assert.ok(m.stats().historySpan>20000)
  assert.equal(m.recall('speech',now,now).frameId,0)
  assert.equal(m.recall('11',now,now).source,'history')
  m.remember(frame(60001))
  assert.equal(m.marker,undefined)
  assert.equal(m.samples.length,1)
  const tiny=new VisualMemory({budget:100})
  tiny.start(0)
  tiny.remember(frame(0))
  assert.equal(tiny.used,0)
})

test('only a matching owner, uninterrupted visual generation and active surface can read',t=>{
  const owner={},feed=new VisionFeed()
  t.after(()=>feed.stop())
  feed.start(owner,null,{speechAt:500})
  const before=frame(500)
  feed.remember(before)
  assert.equal(feed.recall({},'speech',before,before),undefined)
  assert.equal(feed.recall(owner,'speech',before,before).frameId,500)
  feed.remember(frame(600,9))
  const back=frame(700)
  feed.remember(back)
  assert.equal(feed.memory.marker,undefined)
  assert.equal(feed.recall(owner,0,before,back),undefined)
  assert.equal(feed.recall(owner,0,back,back).frameId,700)
  feed.remember({...frame(800),scaleFactor:1})
  assert.equal(feed.memory.samples.length,1)
  feed.stop()
  assert.equal(feed.memory.used,0)
  assert.equal(feed.recall(owner,0,back,back),undefined)
})

test('a foreground race in a single capture also invalidates the old generation',async t=>{
  let calls=0
  const feed=new VisionFeed(()=>{if(++calls===2)throw Error('Focus changed');return frame(calls*100)})
  t.after(()=>feed.stop())
  const owner={}
  feed.start(owner,null,{speechAt:100})
  const before=await feed.read()
  await assert.rejects(feed.read(),/Focus changed/)
  assert.equal(feed.latest,undefined)
  assert.equal(feed.memory.used,0)
  const after=await feed.read()
  assert.equal(feed.recall(owner,0,before,after),undefined)
})

test('voice handoff transfers just the edited speech preview and checks the new surface',()=>{
  const m=new VisualMemory()
  m.start(0)
  for(const t of [0,400,1000,1400])m.remember(frame(t))
  assert.equal(m.editAt(-1200),undefined)
  const edit=m.editAt(1010)
  m.start(undefined,edit)
  const fresh=frame(2000)
  m.remember(fresh)
  assert.equal(m.recall('speech',fresh,fresh).frameId,1000)
  assert.equal(m.recall(2,fresh,fresh),undefined)
  m.start(undefined,edit)
  const changed=frame(2300,9)
  m.remember(changed)
  assert.equal(m.recall('speech',changed,changed),undefined)
  m.start(100)
  m.remember(frame(1001))
  assert.equal(m.marker,undefined)
})

test('preview failures and disabled recording never suppress live capture',async t=>{
  let attempts=0
  const feed=new VisionFeed(()=>frame(100),{memory:{preview:()=>{attempts++;throw Error('preview')}}})
  t.after(()=>feed.stop())
  feed.start({},null,{record:false})
  assert.equal((await feed.read()).time,100)
  assert.equal(attempts,0)
  feed.start({})
  assert.equal((await feed.read()).time,100)
  assert.equal(attempts,1)
  assert.equal(feed.memory.used,0)
})

test('local samples continue during a response without publishing unsolicited cloud images',async t=>{
  const images=[]
  const owner={historyEnabled:true,image:f=>images.push(f.time)}
  let at=1000
  const feed=new VisionFeed(()=>frame(at))
  t.after(()=>feed.stop())
  feed.startSpeech(owner,{speechAt:1000})
  await feed.read()
  at=1200
  await feed.read()
  at=2050
  const reference=await feed.read()
  owner.working=true
  at=3120
  const current=await feed.read()
  assert.deepEqual(images,[1000,2050])
  assert.equal(owner.liveFrame,current)
  assert.equal(feed.memory.samples.length,4)
  assert.equal(feed.recall(owner,'speech',reference,current).frameId,1)
})

test('reuse only the already encoded exact speech marker, with scope and memory budget',t=>{
  const owner={},feed=new VisionFeed(null,{memory:{packed:true}})
  t.after(()=>feed.stop())
  feed.start(owner,null,{speechAt:500})
  const spoken=Object.assign(frame(500),{image:'full-screen-speech'})
  feed.remember(spoken)
  const base=feed.memory.used
  feed.memory.keepSpeechImage(spoken)
  const past=feed.recall(owner,'speech',spoken,spoken)
  assert.equal(past.full,true)
  assert.equal(past.image,spoken.image)
  assert.equal(feed.memory.used,base+Buffer.byteLength(spoken.image))
  assert.doesNotMatch(JSON.stringify(feed.memory),/full-screen-speech/)
  const later=Object.assign(frame(800),{image:'new-screen'})
  feed.remember(later)
  feed.memory.keepSpeechImage(later)
  assert.equal(feed.recall(owner,'speech',later,later).image,spoken.image)
  const switched=frame(900,9)
  feed.remember(switched)
  assert.equal(feed.recall(owner,'speech',later,switched),undefined)
  feed.stop()
  assert.equal(feed.memory.used,0)
})
test('a large speech JPEG cannot push out its own visual memory preview',t=>{
  const owner={},feed=new VisionFeed(null,{memory:{packed:true,budget:100}})
  t.after(()=>feed.stop())
  feed.start(owner,null,{speechAt:200})
  const f=Object.assign(frame(200),{image:'x'.repeat(150)})
  feed.remember(f)
  feed.memory.keepSpeechImage(f)
  const past=feed.recall(owner,'speech',f,f)
  assert.equal(past.full,undefined)
  assert.equal(Buffer.from(past.image,'base64').toString(),'thumb-200')
  assert.ok(feed.memory.used<=100)
})
test('an explicit reference can reuse the model JPEG but never one from an old generation',t=>{
  const owner={},feed=new VisionFeed(null,{evidence:true})
  t.after(()=>feed.stop())
  feed.start(owner,null)
  const f=Object.assign(frame(200),{image:'model-reference'})
  feed.remember(f)
  owner.frame=f
  const next=frame(300)
  feed.remember(next)
  assert.equal(feed.recall(owner,'reference',f,next).image,f.image)
  const other=frame(400,5)
  feed.remember(other)
  assert.equal(feed.recall(owner,'reference',f,other),undefined)
})
