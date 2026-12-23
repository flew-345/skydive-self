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
    assert.equal(validateAction(parsed.action,frame().bounds).ok,icon==='play')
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
test('UIA starts before probe and wins even when icon matches',async()=>{
  const events=[]
  for(const answer of [{blocked:true},{via:'label',action:click},{via:'inside-editor',action:click}]){
    const got=await routeClick(click,frame(),async()=>{events.push('start');await Promise.resolve();events.push('done');return answer},()=>events.push('probe'))
    assert.equal(got,answer)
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
  assert.equal((await routeClick({...click,target:'暂停'},frame(),fallback)).blocked,true)
  assert.equal((await routeClick(click,frame([42,58]),fallback)).blocked,true)
  assert.equal(detectIcon({},click,'play').status,'missing')
})
test('a cross never grants permission or supplies a new close point',async()=>{
  const a={...click,target:'关闭',icon:'cross'}
  assert.equal(iconKind(a),'cross')
  const run=answer=>routeClick(a,frame(),()=>answer,()=>{},()=>({status:'match',hit:{x:20,y:20}}))
  assert.ok((await run({blocked:true})).blocked)
  assert.equal((await run(fallback(a))).action,a)
})
