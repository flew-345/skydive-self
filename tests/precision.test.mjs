import {test} from 'node:test'
import assert from 'node:assert/strict'
import {UiaBridge} from '../src/native/uia.mjs'
import {trackOffset} from '../src/native/track-vision.mjs'
import {validateAction} from '../src/agent/action-validator.mjs'
import {perform} from '../src/main/desktop.mjs'
const frame={bounds:{x:0,y:0,width:1001,height:1001},foreground:1,scaleFactor:2,id:1}
const screen={dipToScreenPoint:p=>({x:p.x*2,y:p.y*2}),screenToDipPoint:p=>({x:p.x/2,y:p.y/2})}
const slider={x:200,y:990,w:1600,h:20,type:'Slider',enabled:true,name:''}
const click={name:'click',target:'进度条',x:740,y:506}
async function lookup(nodes,a=click) {
 const b=new UiaBridge({scriptPath:'unused'})
 b.snapshot=async()=>({nodes})
 return b.groundClick(a,frame,screen)
}
test('2x DPI: retain 80% on wide anonymous track',async()=>{
 assert.deepEqual((await lookup([slider])).action,{...click,y:500})
 assert.equal((await lookup([slider],{...click,x:500,percent:80})).action.x,740)
})
test('vertical volume from bottom',async()=>{
 const result=await lookup([{...slider,x:990,y:200,h:1600,w:20}],{...click,target:'音量条',x:502,percent:75})
 assert.equal(result.action.y,300)
 assert.equal(result.action.x,500)
})
test('ambiguous slider or malformed percentage fails closed',async()=>{
 assert.ok((await lookup([slider,slider])).blocked)
 for(const percent of [-1,101,'30',NaN]) assert.equal(validateAction({...click,percent},frame.bounds).ok,false)
})
test('close symbol needs named button',async()=>{
 const a={...click,target:'❌'}
 assert.ok((await lookup([],a)).blocked)
 assert.equal((await lookup([{...slider,type:'Button',name:'关闭',x:1460,w:40}],a)).via,'label')
})
test('local vision finds shifted thin tracks, rejects blank and duplicate tracks',async()=>{
 for(const rows of [[38],[21],[],[21,43]]) {
  const b=Buffer.alloc(112*64*4)
  for(const y of rows) b.fill(255,(y-1)*448,(y+2)*448)
  const dy=await trackOffset(b,112,64,56,32)
  assert.equal(dy,rows.length===1?rows[0]-32:null)
 }
})
test('hover uncertainty and cursor drift stop before SendInput',async()=>{
 for(const refine of [async()=>null,async p=>p]){
  let status,clicked=false
  await assert.rejects(perform(click,{...frame,time:Date.now()},{
   screen:{getPrimaryDisplay:()=>frame,getCursorScreenPoint:()=>({x:0,y:0})},
   driver:{foreground:()=>1,forWindow:()=>({move(){},click(){clicked=true}})},
   panel:{getNativeWindowHandle:()=>Buffer.alloc(8),getBounds:()=>({x:0,y:0,width:20,height:20})},
   pointer(){},signal:new AbortController().signal,refine,via:'slider',trace:r=>status=r.status
  }),/Uncertain/)
  assert.ok(['uncertain','drift'].includes(status))
  assert.equal(clicked,false)
 }
})

test('speech during glide prevents actual mouse down',async()=>{
 let moves=0,clicked=false
 await assert.rejects(perform(click,{...frame,time:Date.now()},{
   screen:{getPrimaryDisplay:()=>frame,getCursorScreenPoint:()=>({x:0,y:0})},
   driver:{foreground:()=>1,forWindow:()=>({move(){moves++},click(){clicked=true}})},
   panel:{getNativeWindowHandle:()=>Buffer.alloc(8),getBounds:()=>({x:0,y:0,width:20,height:20})},
   pointer(){},signal:new AbortController().signal,interrupted:()=>moves>=2
 }),/Speech interruption/)
 assert.equal(clicked,false)
 assert.equal(moves,2)
})

import {tabClosePoint} from '../src/native/uia.mjs'
test('tab close requires one named tab and its own close button, never the window close',()=>{
 const tab={type:'TabItem',tabOwner:3,name:'错误页面 - 搜索',enabled:true,x:100,y:10,w:300,h:50}
 const other={...tab,tabOwner:4,name:'正确页面',x:400}
 const close={type:'Button',name:'关闭',enabled:true,x:350,y:15,w:40,h:40,tabOwner:3}
 const windowClose={...close,tabOwner:null,x:1900}
 const match=nodes=>tabClosePoint({ok:true,nodes},{name:'click',target:'关闭标签页：错误页面'},frame,screen)
 assert.equal(match([tab,other,close,windowClose]).action.x,185)
 for(const nodes of [[tab,close],[tab,other,windowClose],[tab,other,{...close,tabOwner:4}],[tab,{...other,name:tab.name},close]])
   assert.ok(match(nodes).blocked)
})
