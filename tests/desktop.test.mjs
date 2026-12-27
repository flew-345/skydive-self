import test from 'node:test'
import assert from 'node:assert/strict'
import { capturePrimary, perform, frameSize, pointOnDisplay, encodeFrame } from '../src/main/desktop.mjs'

const bounds={x:0,y:0,width:1440,height:900}
const screen={getCursorScreenPoint:()=>({x:100,y:100}),getPrimaryDisplay:()=>({bounds,id:5,scaleFactor:2}),getAllDisplays:()=>[{},{}]}
test('selects primary screen at high DPI and fits JPEG byte budget',async()=>{
  const qualities=[]
  const capturer={getSources:async opts=>{
    assert.deepEqual(opts.thumbnailSize,{width:1728,height:1080})
    return [{display_id:'2'}, {display_id:'5',thumbnail:{isEmpty:()=>false,toJPEG:q=>{
      qualities.push(q)
      return q>70?Buffer.alloc(210000):Buffer.from('pixel')
    }}}]
  }}
  const frame=await capturePrimary(screen,capturer,{foreground:()=>123})
  assert.deepEqual(qualities,[82,68])
  assert.equal(Buffer.from(frame.image,'base64').toString(),'pixel')
  assert.deepEqual(frameSize(1080,1920),{width:608,height:1080})
  assert.deepEqual(pointOnDisplay(bounds,1000,1000),{x:1439,y:899})
  await assert.rejects(capturePrimary(screen,{getSources:async()=>[{display_id:'2'}]}, {foreground:()=>123}))
})
test('only an oversized outgoing copy is reduced and subsequent reads use the encoded result',async()=>{
  const sizes=[]
  function bitmap({width,height}){
    return {isEmpty:()=>false,getSize:()=>({width,height}),
      resize:size=>{sizes.push(size);return {...bitmap(size),toBitmap:()=>Buffer.alloc(160*90*4)}},
      toJPEG:q=>width>=1728||q>22?Buffer.alloc(210000):Buffer.from('fits')}
  }
  const raw=bitmap({width:2880,height:1800})
  const frame=await capturePrimary(screen,{getSources:async()=>[{display_id:'5',thumbnail:raw}]},{foreground:()=>1},true)
  assert.equal(frame.raw,raw)
  assert.equal(frame.reduced,undefined)
  assert.equal(Buffer.from(frame.image,'base64').toString(),'fits')
  assert.equal(frame.reduced,true)
  assert.deepEqual([frame.jpegBytes,frame.jpegQuality,frame.encodeAttempts],[4,22,7])
  const small=sizes.at(-1)
  assert.ok(small.width<1728 && Math.abs(small.width/small.height-1.6)<.002)
  assert.equal(frame.image,frame.image)
  assert.equal(sizes.length,3)
  assert.deepEqual(raw.getSize(),{width:2880,height:1800})
})
test('a broken encoder or a resize that makes no progress cannot loop',()=>{
  let calls=0
  const raw={isEmpty:()=>false,getSize:()=>({width:1920,height:1080}),
    resize:()=>({...raw}),toJPEG:()=>{calls++;return Buffer.alloc(200000)}}
  assert.throws(()=>encodeFrame(raw),/Frame too large/)
  assert.equal(calls,7)
  assert.throws(()=>encodeFrame({...raw,toJPEG:()=>Buffer.alloc(0)}),/Frame too large/)
})
test('click shows pointer at matching position, abort during preview prevents input',async()=>{
  const frame={id:5,bounds,foreground:123,time:Date.now()}
  const seen=[]
  const controller=new AbortController()
  const args={screen,driver:{foreground:()=>123,forWindow:()=>({move:p=>seen.push(p),click:()=>seen.push('click')})},
    panel:{getNativeWindowHandle:()=>Buffer.alloc(8),getBounds:()=>({x:1200,y:740,width:224,height:66})},
    pointer:p=>seen.push(p),signal:controller.signal}
  const action={name:'click',x:500,y:500}
  await perform(action,frame,args)
  assert.deepEqual(seen.slice(-3),[{x:720,y:450},'click',{x:720,y:450,click:true}])
  const length=seen.length
  const task=perform(action,frame,args)
  controller.abort()
  await assert.rejects(task)
  assert.equal(seen.length,length)
})
test('aborting drag releases the mouse even if the target lost focus',async()=>{
  const frame={id:5,bounds,foreground:123,time:Date.now()}
  const controller=new AbortController()
  let released=0
  const input={move:()=>{},holdLeft:()=>{
    setTimeout(()=>controller.abort(),30)
    return ()=>released++
  }}
  const args={screen,driver:{foreground:()=>123,forWindow:()=>input},
    panel:{getNativeWindowHandle:()=>Buffer.alloc(8),getBounds:()=>({x:1200,y:740,width:224,height:66})},
    pointer:()=>{},signal:controller.signal}
  await assert.rejects(perform({name:'drag',x:500,y:500,toX:800,toY:100},frame,args))
  assert.equal(released,1)
})
