import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {VisionFeed} from '../src/main/vision-feed.mjs'
import {capturePrimary,focusedView} from '../src/main/desktop.mjs'

function frame(time,foreground=1){
  return {time,foreground,id:7,bounds:{width:100,height:50},sample:Buffer.alloc(160*90*4)}
}
test('demand reads share capture but post-action feedback fences off a pre-action capture',async t=>{
  const first=Promise.withResolvers()
  let calls=0
  const feed=new VisionFeed(async()=>++calls===1?first.promise:frame(calls))
  feed.start({},()=>{})
  t.after(()=>feed.stop())
  const a=feed.read(),b=feed.read()
  const result=feed.feedback(frame(0),{name:'click'},0)
  first.resolve(frame(1))
  assert.equal(await a,await b)
  assert.equal((await result).frameId,2)
  assert.equal(feed.latest.feedbackReads,1)
  assert.ok(Number.isFinite(feed.latest.fenceMs) && feed.latest.fenceMs>=0)
  assert.equal(calls,2)
})
test('a stopped session cannot publish its last frame or restart the producer',async()=>{
  const deferred=Promise.withResolvers()
  let calls=0
  const seen=[]
  const feed=new VisionFeed(()=>++calls===1?deferred.promise:frame(2))
  feed.start({},f=>seen.push(f))
  const old=feed.read()
  await tick()
  feed.stop()
  feed.start({},f=>seen.push(f))
  const current=await feed.read()
  deferred.resolve(frame(1))
  await assert.rejects(old,/No frame/)
  assert.deepEqual(seen,[current])
  feed.stop()
  assert.equal(feed.bytes,0)
  assert.equal(feed.latest,undefined)
  await assert.rejects(feed.read(),/No frame/)
})
test('history is bounded by bytes, age, count and foreground ownership',async t=>{
  let n=0
  const feed=new VisionFeed(()=>frame(++n),{budget:160000,maxAge:5,maxFrames:3})
  t.after(()=>feed.stop())
  feed.start({},()=>{})
  for(let j=0;j<5;j++)await feed.read()
  assert.equal(feed.history.length,2)
  assert.ok(feed.bytes<=160000)
  feed.remember(frame(80))
  assert.equal(feed.history.length,1)
  feed.remember(frame(81,2))
  assert.equal(feed.history.length,1)
  assert.equal(feed.latest.foreground,2)
})
test('feed statistics include local frames, exclude cancelled reads and never contain pixels',async t=>{
  const logs=[],pending=Promise.withResolvers()
  let n=0
  const feed=new VisionFeed(()=>{
    if(++n===2)throw Error('Focus changed')
    if(n===4)return pending.promise
    return {...frame(n),sourceMs:10*n,image:'private-pixels'}
  })
  const owner={log:(event,fields)=>logs.push({event,...fields})}
  t.after(()=>feed.stop())
  feed.start(owner,null,{record:false})
  await Promise.all([feed.read(),feed.read()])
  await assert.rejects(feed.read(),/Focus changed/)
  await feed.read()
  const stale=feed.read()
  await Promise.resolve()
  feed.stop()
  feed.start(owner,null)
  pending.resolve(frame(4))
  await assert.rejects(stale,/No frame/)
  assert.equal(logs.length,1)
  assert.equal(logs[0].event,'capture_summary')
  assert.deepEqual(['feedFrames','meanSourceMs','maxSourceMs','feedFailures','focusChanges'].map(k=>logs[0][k]),[2,20,30,1,1])
  assert.equal(feed.stats().feedFrames,0)
  assert.equal(feed.stats().feedFailures,0)
  assert.doesNotMatch(JSON.stringify(logs),/private-pixels|foreground|sample/)
})
test('click feedback waits for new foreground to settle after the first change',async t=>{
  const feed=new VisionFeed(()=>frame(3,2))
  feed.start({},()=>{})
  t.after(()=>feed.stop())
  const f=await feed.feedback(frame(2),{name:'click'})
  assert.equal(f.foreground,2)
  assert.equal(f.feedbackWindow.status,'settled')
  assert.ok(f.feedbackReads>1)
  assert.ok(f.feedbackWindow.ms>=340)
})
test('capture retries after failure and repeated starts do not fork a loop',async t=>{
  let attempts=0
  const owner={},feed=new VisionFeed(()=>{if(!attempts++)throw Error('Focus changed');return frame(2)})
  feed.start(owner,()=>{})
  t.after(()=>feed.stop())
  await assert.rejects(feed.read(),/Focus changed/)
  feed.start(owner,()=>{})
  await feed.read()
  assert.equal(attempts,2)
})
test('local 4K pixels stay uncompressed until a consumer requests full or detail media',async()=>{
  const bounds={x:0,y:0,width:1920,height:1080}
  let crops=[],jpeg=0
  const raw={
    getSize:()=>({width:3840,height:2160}),isEmpty:()=>false,
    crop:r=>{crops.push(r);return raw},
    resize:r=>({isEmpty:()=>false,toBitmap:()=>Buffer.alloc(r.width*r.height*4),
      toJPEG:()=>{jpeg++;return Buffer.from(String(r.width))}})
  }
  const f=await capturePrimary({getPrimaryDisplay:()=>({id:7,bounds,scaleFactor:2})},{
    getSources:async opts=>{
      assert.deepEqual(opts.thumbnailSize,raw.getSize())
      return [{display_id:'7',thumbnail:raw}]
    }
  },{foreground:()=>42},true)
  assert.equal(jpeg,0)
  assert.equal(f.encodeMs,undefined)
  assert.ok(f.sourceMs>=0 && f.sampleMs>=0 && f.visualTime<=f.time)
  assert.equal(focusedView(f,{x:-1,y:1000}),undefined)
  assert.equal(Buffer.from(focusedView(f,{x:1000,y:0}).image,'base64').toString(),'1280')
  assert.deepEqual(crops,[{x:3200,y:0,width:640,height:400}])
  assert.equal(f.image,f.image)
  assert.equal(Buffer.from(f.image,'base64').toString(),'1920')
  assert.ok(f.resizeMs>=0 && f.encodeMs>=0)
  assert.equal(jpeg,2)
})

test('unchanged first sample keeps observing until the delayed effect arrives',async t=>{
  let n=0
  const feed=new VisionFeed(()=>{
    const result=frame(++n)
    if(n>1)result.sample.fill(255)
    return result
  })
  feed.start({},()=>{})
  t.after(()=>feed.stop())
  const result=await feed.feedback(frame(0),{name:'click',x:120,y:90},500)
  assert.equal(result.frameId,2)
  assert.equal(result.feedbackReads,2)
})
test('sampling preserves acquisition timestamps and resets the cadence across windows',async t=>{
  let n=0
  const feed=new VisionFeed(()=>({...frame(++n*200,n===3?2:1),visualTime:n*200-91}))
  t.after(()=>feed.stop())
  feed.start({},null)
  const a=await feed.read(),b=await feed.read(),c=await feed.read()
  assert.deepEqual([a.visualTime,b.visualTime,c.visualTime],[109,309,509])
  assert.deepEqual([a.intervalMs,b.intervalMs,c.intervalMs],[undefined,200,undefined])
})
test('stopping during feedback does not read the next utterance, even on the same connection',async t=>{
  const owner={}
  const feed=new VisionFeed(()=>frame(1))
  feed.start(owner,()=>{})
  t.after(()=>feed.stop())
  const result=feed.feedback(frame(0),{name:'click',x:10,y:10},300)
  await tick()
  feed.stop()
  feed.start(owner,()=>{})
  await assert.rejects(result,/No frame/)
})
