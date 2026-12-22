import test from 'node:test'
import assert from 'node:assert/strict'
import { capturePrimary, perform, frameSize, pointOnDisplay } from '../src/main/desktop.mjs'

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
test('click shows pointer at matching position, abort during preview prevents input',async()=>{
  const frame={id:5,bounds,foreground:123,time:Date.now()}
  const seen=[]
  const controller=new AbortController()
  const args={screen,driver:{foreground:()=>123,forWindow:()=>({move:p=>seen.push(p),click:()=>seen.push('click')})},
    panel:{getNativeWindowHandle:()=>Buffer.alloc(8),getBounds:()=>({x:1200,y:740,width:224,height:66})},
    pointer:p=>seen.push(p),signal:controller.signal}
  const action={name:'click',x:500,y:500}
  await perform(action,frame,args)
  assert.deepEqual(seen.slice(-4),[{x:720,y:450},{x:720,y:450,click:false},{x:720,y:450,click:true},'click'])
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

test('verifies input focus before typing and never dispatches into a stale focus',async()=>{
  const frame={id:5,bounds,foreground:123,time:Date.now()}
  let typed=0
  const checks=[]
  const controller=new AbortController()
  const args={screen,driver:{foreground:()=>123,sameMonitor:()=>true,forWindow:()=>({type:()=>{typed++}})},
    panel:{getNativeWindowHandle:()=>Buffer.alloc(8),getBounds:()=>({x:1200,y:740,width:224,height:66})},
    overlay:{getNativeWindowHandle:()=>Buffer.alloc(8)},
    pointer:()=>{},signal:controller.signal,
    focusAnchor:{x:500,y:500,bounds,scaleFactor:2},
    verifyFocus:async (action,current,anchor)=>{checks.push({action:action.name,anchor});return {ok:false,kind:'mismatch',reason:'焦点仍在另一个输入框'}}}
  await assert.rejects(perform({name:'type',text:'should not type'},frame,args),error=>error.code==='FOCUS_CHECK'&&error.kind==='mismatch')
  assert.equal(typed,0)
  assert.equal(checks.length,1)
  assert.equal(checks[0].action,'type')
  assert.equal(checks[0].anchor.x,500)
})
