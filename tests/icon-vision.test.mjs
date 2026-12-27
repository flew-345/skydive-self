import test from 'node:test'
import assert from 'node:assert/strict'
import {detectIcon,routeClick,verifyIcon,iconKind} from '../src/native/icon-vision.mjs'
import {normalizeModelAction} from '../src/agent/model-action.mjs'
import {validateAction} from '../src/agent/action-validator.mjs'
const click={name:'click',target:'播放',x:500,y:500}
const fallback=a=>({via:'coordinates',action:a})
function frame(centers=[56],ink=10){
  return {bounds:{x:0,y:0,width:101,height:101},scaleFactor:1,id:1,foreground:42,
    raw:{getSize:()=>({width:101,height:101}),crop:({x,y,width,height})=>({toBitmap(){
      const data=Buffer.alloc(width*height*4,255)
      for(let i=0;i<height;i++)for(let j=0;j<width;j++){
        if(centers.some(c=>x+j>=c-6&&x+j<=c+6&&Math.abs(y+i-50)<=(c+6-x-j)*.65)){
          const k=(i*width+j)*4
          data.fill(ink,k,k+3)
        }
      }
      return data
    }})}}
}
test('model icon survives parsing and validation only for permitted click shapes',()=>{
  for(const icon of ['play','unsupported']){
    const parsed=normalizeModelAction({action:'click',x:500,y:500,target:'播放',icon})
    assert.equal(validateAction(parsed.action,frame().bounds).ok,true)
    assert.equal(parsed.action.icon,icon==='play'?'play':undefined)
    assert.equal(validateAction({...parsed.action,icon},frame().bounds).ok,icon==='play')
  }
  assert.equal(normalizeModelAction({action:'move',icon:'play'}).ok,false)
})
test('no neural probe for text, drawing, sliders, sensitive actions or non-single clicks',async()=>{
  let calls=0
  for(const delta of [{target:'设置'},{name:'draw_path'},{target:'进度条',icon:'play'},{target:'发送',icon:'play'},{button:'right'},{count:2},{x:undefined}]){
    const a={...click,...delta}
    await routeClick(a,frame(),()=>({blocked:true}),()=>{},()=>{calls++})
  }
  assert.equal(calls,0)
})
test('UIA starts before probe, an empty vote leaves icon evidence available',async()=>{
  const events=[]
  for(const answer of [{blocked:true},{via:'label',action:click},{via:'inside-editor',action:click}]){
    const got=await routeClick(click,frame(),async()=>{events.push('start');await Promise.resolve();events.push('done');return answer},event=>{if(event==='icon_probe')events.push('probe')})
    if(answer.blocked)assert.equal(got.via,'icon')
    else assert.deepEqual(got,answer)
  }
  assert.deepEqual(events.slice(0,3),['start','probe','done'])
})
test('local inference snaps to a unique play icon, rechecks after hover and rejects motion',async()=>{
  const f=frame()
  const r=await routeClick(click,f,fallback)
  assert.equal(r.via,'icon')
  assert.equal(r.action.x,560)
  assert.ok(verifyIcon(f,frame([56],70),click,r.action))
  for(const next of [frame([]),frame([51]),frame([42,58]),{...frame(),foreground:8}])
    assert.equal(verifyIcon(f,next,click,r.action),false)
})
test('wrong or multiple visible icons cannot redirect a click',async()=>{
  const pause={...click,target:'暂停'}
  assert.deepEqual(await routeClick(pause,frame(),fallback),fallback(pause))
  assert.deepEqual(await routeClick(click,frame([42,58]),fallback),{...fallback(click),ambiguous:true})
  assert.deepEqual(await routeClick(click,frame(),fallback,()=>{},()=>{throw Error('offline')}),fallback(click))
  assert.equal(detectIcon({},click,'play').status,'missing')
})
test('a distant cross does not redirect a click when UIA has no candidate',async()=>{
  const a={...click,target:'关闭',icon:'cross'}
  assert.equal(iconKind(a),'cross')
  const run=answer=>routeClick(a,frame(),()=>answer,()=>{},()=>({status:'match',hit:{x:20,y:20}}))
  assert.deepEqual((await run({blocked:true})).action,a)
  assert.deepEqual((await run(fallback(a))).action,a)
})

test('a contour resolves two real DNN candidates without averaging their centres',async()=>{
 const f=frame([42,58])
 assert.equal(detectIcon(f,click,'play').status,'ambiguous')
 const box={left:510,right:660,top:400,bottom:600,canSnap:true,x:550,y:500,margin:-1}
 const r=await routeClick(click,f,fallback,()=>{},detectIcon,async()=>[box])
 assert.equal(r.action.x,580)
 assert.equal(r.via,'icon')
})
test('conflicting icon does not discard the matching visual and accessibility position',async()=>{
 const ui={via:'label',action:{...click,x:450}}
 const r=await routeClick(click,frame(),()=>ui,()=>{},()=>({status:'conflict'}),async()=>[
   {left:400,right:500,top:400,bottom:600,canSnap:true,x:470,y:500,margin:0}])
 assert.deepEqual(r,ui)
})
test('a local icon and button together outweigh a far matching label',async()=>{
 const ui={via:'label',action:{...click,x:780}}
 const box={left:520,right:620,top:410,bottom:590,canSnap:true,x:550,y:500,margin:-2}
 const r=await routeClick(click,frame(),()=>ui,()=>{},detectIcon,async()=>[box])
 assert.equal(r.action.x,560)
})

test('candidate trace explains the score and preserves the actual selected point',async()=>{
  const rows=[]
  const result=await routeClick(click,frame(),async()=>fallback(click),(event,data)=>rows.push({event,...data}))
  assert.ok(rows.find(r=>r.event==='icon_inference'&&r.count>0&&r.score>.97))
  const winner=rows.find(r=>r.event==='point_candidate'&&r.reason==='selected')
  assert.equal(winner.kind,result.via)
  assert.equal(winner.pointX,result.action.x)
  assert.equal(winner.score,winner.base+winner.support*4-winner.penalty)
})

test('descriptive glyph suffix is a local hint without forcing a shape on ordinary controls',()=>{
  assert.equal(iconKind({...click,target:'视频首页标签页的关闭按钮'}),'cross')
  assert.equal(iconKind({...click,target:'工具面板叉号图标'}),'cross')
  assert.equal(iconKind({...click,target:'关闭自动播放功能'}),undefined)
  assert.equal(iconKind({...click,target:'删除并关闭按钮'}),undefined)
})
