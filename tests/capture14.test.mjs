import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setImmediate as tick} from 'node:timers/promises'
import {desktopCapture} from '../src/main/desktop-capture.mjs'
import {VisualMemory} from '../src/main/visual-memory.mjs'
import {VisionFeed} from '../src/main/vision-feed.mjs'
import {focusedView} from '../src/main/desktop.mjs'
import {preview} from '../src/native/capture-preview.cjs'

function image(width,height,value=1){
  return {getSize:()=>({width,height}),isEmpty:()=>false,
    resize:s=>image(s.width,s.height,value),crop:s=>image(s.width,s.height,value),
    toBitmap:()=>Buffer.alloc(width*height*4,value),toJPEG:()=>Buffer.from([value])}
}
function packet(value=1){
  const now=Date.now()
  return {captured:now,presented:now,downsampleMs:3,buffer:new Uint8Array(32*24*4).fill(value).buffer,
    small:new Uint8Array(16*12*4).fill(value).buffer,previewWidth:16,previewHeight:12}
}
function mock(actions=[],extra={}){
  const ctx={foreground:3,workers:[],fallback:0,mapped:0,small:0,displays:1,requests:[],events:[]}
  const primary={id:42,scaleFactor:2,bounds:{x:0,y:0,width:16,height:12}}
  ctx.primary=primary
  const opts={
    enabled:true,
    screen:{getPrimaryDisplay:()=>primary,getAllDisplays:()=>Array(ctx.displays).fill(primary)},
    driver:{foreground:()=>ctx.foreground},
    nativeImage:{createFromBitmap(buffer,{width,height}){
      if(width===32)ctx.mapped++;else ctx.small++
      return image(width,height,buffer[0])
    }},
    capturer:{async getSources(){
      ctx.fallback++
      return [{display_id:'42',thumbnail:image(32,24,202)}]
    }},
    open(){
      const w=new EventEmitter()
      ctx.workers.push(w)
      w.postMessage=m=>{
        if(m.stop){w.stopped=true;return}
        ctx.requests.push(m)
        const act=actions.shift()??packet()
        queueMicrotask(()=>typeof act==='function'?act(w,m):w.emit('message',act))
      }
      return w
    },
    ...extra
  }
  ctx.capture=desktopCapture(opts)
  ctx.owner={log:(event,data)=>ctx.events.push({event,...data})}
  return ctx
}
test('full captures stay lazy while previews, cadence and history operate on detached copies',async t=>{
  const speechAt=Date.now()
  const ctx=mock([packet(12),packet(18)])
  const feed=new VisionFeed(ctx.capture,{memory:{packed:true}})
  feed.start(ctx.owner,null,{speechAt})
  t.after(()=>feed.stop())
  const first=await feed.read(),second=await feed.read()
  assert.equal(ctx.mapped,0)
  assert.equal(ctx.small,2)
  assert.equal(first.preview,undefined)
  assert.equal(first.sample[0],12)
  assert.equal(second.sample[0],18)
  assert.equal(feed.memory.hot.length,2)
  assert.equal(feed.memory.samples.length,2)
  assert.equal(feed.stats().nativeFrames,2)
  assert.equal(ctx.fallback,0)
  assert.ok(feed.recall(ctx.owner,'speech',second,second))
  assert.equal(ctx.mapped,0)
  assert.equal(Buffer.from(focusedView(first,{x:220,y:440}).image,'base64')[0],12)
  assert.equal(Buffer.from(first.image,'base64')[0],12)
  assert.equal(ctx.mapped,1)
  assert.equal(Buffer.from(second.image,'base64')[0],18)
  assert.equal(ctx.mapped,2)
  assert.doesNotMatch(JSON.stringify(ctx.events),/buffer|packet|foreground/)
  feed.stop()
  assert.ok(ctx.workers[0].stopped)
  assert.equal(feed.memory.used,0)
})
test('an old native result cannot satisfy an action fence',async t=>{
  const p=packet()
  p.presented-=2000
  const ctx=mock([packet(),p])
  const feed=new VisionFeed(ctx.capture)
  feed.start(ctx.owner,null)
  t.after(()=>feed.stop())
  const before=await feed.read()
  const after=await feed.feedback(before,{name:'click'},0)
  assert.equal(after.captureRoute,'pre_input')
  assert.equal(ctx.fallback,1)
  assert.ok(ctx.requests[1].since>p.presented)
  assert.equal(after.sample[0],202)
})
test('a static poll creates no false frame, a joining demand obtains an actual observation',async t=>{
  const idle={unchanged:true}
  const ctx=mock([packet(),idle,idle,idle])
  const feed=new VisionFeed(ctx.capture)
  feed.start(ctx.owner,null)
  t.after(()=>feed.stop())
  const first=await feed.read()
  assert.equal(await feed.read(0,true),null)
  assert.equal(feed.latest,first)
  assert.equal(feed.stats().feedFrames,1)
  assert.equal(feed.memory.samples.length,1)
  const poll=feed.read(0,true)
  const user=feed.read()
  assert.equal(await poll,null)
  assert.equal((await user).captureRoute,'idle')
  assert.equal(ctx.fallback,1)
  assert.equal(feed.stats().idlePolls,2)
})
test('stop while native capture is pending never starts an Electron fallback or feeds the new session',async()=>{
  const ctx=mock([()=>{},packet(7)])
  const old=ctx.capture()
  await tick()
  ctx.capture.close()
  const current=ctx.capture()
  ctx.workers[0].emit('message',packet(100))
  await assert.rejects(old,/No frame/)
  assert.equal((await current).sample[0],7)
  assert.equal(ctx.fallback,0)
  assert.equal(ctx.workers.length,2)
  ctx.capture.close()
})
test('even an already running slow fallback is invalidated on close',async()=>{
  const slow=Promise.withResolvers()
  const ctx=mock([],{enabled:false,capturer:{getSources:()=>slow.promise}})
  const read=ctx.capture()
  ctx.capture.close()
  slow.resolve([{display_id:'42',thumbnail:image(32,24)}])
  await assert.rejects(read,/No frame/)
})
test('unsupported displays and compatibility mode never create a native worker',async()=>{
  const ctx=mock()
  ctx.displays=2
  assert.equal((await ctx.capture()).captureRoute,'display')
  ctx.displays=1;ctx.primary.rotation=90
  assert.equal((await ctx.capture()).captureRoute,'display')
  ctx.primary.rotation=0;ctx.primary.bounds.width=2600
  assert.equal((await ctx.capture()).captureRoute,'display')
  assert.equal(ctx.workers.length,0)
  const other=mock([],{enabled:false})
  assert.equal((await other.capture()).captureRoute,'electron')
  assert.equal(other.workers.length,0)
})
test('corrupt data, worker failure, timeout and access denial degrade without repeated initialization',async()=>{
  for(const fail of [{error:true,hr:0x80070005},{...packet(),buffer:new ArrayBuffer(2)},
    w=>w.emit('error',Error('driver')),w=>w.emit('exit',1),()=>{}]){
    const ctx=mock([fail],{timeoutMs:25})
    assert.equal((await ctx.capture()).nativeCapture,false)
    assert.equal((await ctx.capture()).captureRoute,'fallback')
    assert.equal(ctx.workers.length,1)
    assert.equal(ctx.fallback,2)
    ctx.capture.close()
    assert.equal((await ctx.capture()).nativeCapture,true)
    ctx.capture.close()
  }
})
test('access loss reopens a fresh session after returning an Electron frame',async()=>{
  const ctx=mock([{error:true,hr:0x887a0026},packet(14)])
  assert.equal((await ctx.capture()).captureRoute,'access_lost')
  assert.equal((await ctx.capture()).sample[0],14)
  assert.ok(ctx.workers[0].stopped)
  assert.equal(ctx.workers.length,2)
  ctx.capture.close()
})
test('a late read never blocks the queue or overwrites a newer compatibility image',async t=>{
  const ctx=mock([packet(1),()=>{},packet(3)],{waitMs:5,timeoutMs:1000})
  t.after(()=>ctx.capture.close())
  assert.equal((await ctx.capture()).sample[0],1)
  assert.equal((await ctx.capture()).captureRoute,'driver_wait')
  assert.equal((await ctx.capture()).sample[0],202)
  assert.equal(ctx.requests.length,2)
  ctx.workers[0].emit('message',packet(99))
  assert.equal((await ctx.capture()).sample[0],3)
  assert.equal(ctx.small,2)
  assert.equal(ctx.requests.length,3)
  assert.equal(ctx.workers.length,1)
})
test('an action or app switch fences later polls even when the first observation was from Electron',async()=>{
  for(const switchApp of [true,false]){
    const stale=packet(66)
    stale.presented-=5000
    const ctx=mock([packet(14),{unchanged:true},stale,w=>w.emit('message',packet(22))])
    await ctx.capture()
    if(switchApp)ctx.foreground++
    assert.equal((await ctx.capture({since:switchApp?0:Date.now()})).captureRoute,'idle')
    assert.equal((await ctx.capture({background:true})).captureRoute,'pre_input')
    assert.ok(ctx.requests[2].since>stale.presented)
    assert.equal(ctx.requests[2].urgent,false)
    assert.equal((await ctx.capture()).sample[0],22)
    ctx.capture.close()
  }
})
test('stopping the feed before a new owner starts clears all retained imagery and its clock',async()=>{
  const ctx=mock([packet(1),packet(2)])
  const feed=new VisionFeed(ctx.capture,{memory:{packed:true}})
  feed.start(ctx.owner,null,{speechAt:Date.now()})
  const old=await feed.read()
  feed.stop()
  assert.equal(feed.bytes+feed.memory.used,0)
  const next={}
  feed.start(next,null)
  const live=await feed.read()
  assert.equal(feed.recall(next,'speech',old,live),undefined)
  assert.equal(feed.recall(ctx.owner,0,old,live),undefined)
  assert.equal(live.sample[0],2)
  assert.equal(ctx.workers.length,2)
  assert.equal(ctx.requests.at(-1).since,0)
  feed.stop()
})
test('focus or scale change during capture never maps the old pixels or history',async()=>{
  for(const change of [ctx=>ctx.foreground++,ctx=>ctx.primary.scaleFactor=1]){
    const ctx=mock([packet(),w=>{change(ctx);w.emit('message',packet())}])
    const feed=new VisionFeed(ctx.capture,{memory:{packed:true}})
    feed.start(ctx.owner,null)
    await feed.read()
    await assert.rejects(feed.read(),/Focus changed/)
    assert.equal(ctx.small,1)
    assert.equal(ctx.fallback,0)
    assert.equal(feed.memory.used,0)
    assert.equal(feed.latest,undefined)
    feed.stop()
  }
})
test('an odd-sized edge cell and all color channels survive the worker area filter',()=>{
  for(const [w,h] of [[1,2],[719,479],[721,481],[1366,768],[2880,1920],[3840,2160]]){
    const a=new Uint32Array(w*h)
    a.fill(0xff8c6332)
    a[a.length-1]=0xffec3332
    const out=preview(a.buffer,w,h)
    const pixels=new Uint32Array(out.small)
    assert.ok(out.previewWidth<=720&&out.previewHeight<=480)
    assert.equal(pixels[0],0xff8c6332)
    const step=Math.ceil(Math.max(w/720,h/480))
    const n=(w%step||step)*(h%step||step)
    const last=0xff000000|((140+96/n)<<16)|((99-48/n)<<8)|50
    assert.equal(pixels.at(-1),last>>>0)
  }
  assert.throws(()=>preview(new ArrayBuffer(5),1,1),/geometry/)
})
function sample(i,foreground=1){
  return {time:i*50,frameId:i,foreground,id:8,bounds:{width:1440,height:960,x:0,y:0},scaleFactor:2,
    preview:image(720,480,i%255)}
}
test('packed memory shares one cap, protects the speech marker and hands off just the corrected frame',()=>{
  const m=new VisualMemory({packed:true})
  m.start(0)
  for(let i=0;i<=280;i++)m.remember(sample(i))
  assert.equal(m.hot.length,16)
  assert.equal(m.samples.length,242)
  assert.equal(m.stats().historySpan,14000)
  assert.equal(m.used,16*480*320*4+242)
  assert.equal(m.recall('speech',sample(280),sample(280)).frameId,0)
  assert.equal(m.recall(0,sample(220),sample(280)).frameId,220)
  assert.doesNotMatch(JSON.stringify(m.samples)+JSON.stringify(m.hot),/packet|image|raw/)
  const edit=m.editAt(11700)
  m.start(undefined,edit)
  assert.equal(m.hot.length,0)
  assert.equal(m.used,1)
  m.remember(sample(290))
  const hit=m.recall('speech',sample(290),sample(290))
  assert.equal(Buffer.from(hit.image,'base64')[0],234)
  assert.equal(m.recall(2,sample(290),sample(290)),undefined)
  m.remember(sample(292,12))
  assert.equal(m.recall('speech',sample(292,12),sample(292,12)),undefined)
  m.start(0)
  m.remember(sample(0))
  m.remember(sample(1201))
  assert.equal(m.marker.frameId,0)
  assert.equal(m.samples.length,1)
  assert(!m.samples.includes(m.marker))
  assert.equal(m.used,m.hotBytes+m.bytes+m.marker.bytes)
  assert.equal(m.recall('speech',sample(1201),sample(1201)).full,undefined)
  m.clear()
  assert.equal(m.marker,undefined)
  assert.equal(m.used,0)
})
test('under memory pressure motion copies are sacrificed before the history or anchor',()=>{
  const m=new VisualMemory({packed:true})
  m.start(0)
  for(let i=0;i<=280;i++){
    const f=sample(i)
    f.preview.toJPEG=()=>Buffer.alloc(190*1024)
    m.remember(f)
    assert.ok(m.used<=40*1048576)
  }
  assert.equal(m.hot.length,0)
  // The onset still belongs to the 21 s archive at t=14 s.
  assert.equal(m.samples.length,Math.floor(40*1048576/(190*1024)))
  assert.equal(m.samples[0],m.marker)
  assert.equal(m.marker.frameId,0)
})
