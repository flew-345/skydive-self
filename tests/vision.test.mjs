import test from 'node:test'
import assert from 'node:assert/strict'
import { VisualObserver, mapZoom, changed, rates, regionDiff, screenEvidence } from '../src/main/vision.mjs'
import { validObservation, observationHooks, observationTools } from '../src/main/observation-tools.mjs'
import { UiaBridge } from '../src/native/uia.mjs'
import { screenEffect } from '../src/agent/screen-effect.mjs'

const bounds={x:0,y:0,width:1001,height:1001}
const frame=(id=1)=>({time:Date.now(),frame_id:id,id:1,foreground:2,bounds,scaleFactor:1,sample:Buffer.alloc(160*90*4),image:'jpeg'+id})
const screen={dipToScreenPoint:p=>p,screenToDipPoint:p=>p}
const p={x:500,y:500}
const candidate={x:480,y:560,width:120,height:60}
function paintNormalized(buffer,region,value=255) {
  const w=160,h=90
  const left=Math.max(0,Math.min(w-1,Math.floor(region.x*(w-1)/1000)))
  const right=Math.max(left+1,Math.min(w,Math.floor((region.x+region.width)*(w-1)/1000)+1))
  const top=Math.max(0,Math.min(h-1,Math.floor(region.y*(h-1)/1000)))
  const bottom=Math.max(top+1,Math.min(h,Math.floor((region.y+region.height)*(h-1)/1000)+1))
  for(let y=top;y<bottom;y++) for(let x=left;x<right;x++) {
    const i=(y*w+x)*4
    buffer[i]=buffer[i+1]=buffer[i+2]=value
  }
}
const layerRegion=(layer,bounds)=>({
  x:(layer.x-bounds.x)*1000/(bounds.width-1), y:(layer.y-bounds.y)*1000/(bounds.height-1),
  width:layer.width*1000/(bounds.width-1),height:layer.height*1000/(bounds.height-1),
})

test('candidate bounds catch small target motion that point and whole-screen thresholds miss', async () => {
  const before=frame(1), after=frame(2)
  paintNormalized(before.sample,candidate)
  paintNormalized(after.sample,{...candidate,y:candidate.y+70})
  const wrongPoint={name:'click',x:500,y:900}
  assert.equal(regionDiff(before,after,candidate),1)
  assert.equal(changed(before,after,{name:'key',key:'ENTER'}),'')
  assert.equal(changed(before,after,wrongPoint),'')
  assert.equal(changed(before,after,wrongPoint,[candidate]),'target')
  assert.equal(changed(before,after,wrongPoint,[null,{x:0,y:0,width:0,height:10}]),'')
  const observer=new VisualObserver({read:async()=>after})
  await assert.rejects(observer.guard(before,wrongPoint,{candidates:[candidate]}),
    error=>error.code==='STALE_FRAME' && error.reason==='target' && error.region?.x===candidate.x)
})

test('remote video animation is weak completion evidence and does not veto a stable target', async () => {
  const before=frame(1), after=frame(2)
  paintNormalized(after.sample,{x:100,y:100,width:700,height:800})
  const click={name:'click',x:900,y:900}
  const target={x:850,y:750,width:100,height:100}
  assert.equal(changed(before,after,{name:'key',key:'ENTER'}),'scene')
  assert.equal(changed(before,after,click),'')
  assert.equal(changed(before,after,click,[target]),'')
  assert.deepEqual(screenEvidence(before,after,click,{candidates:[target]}),{effect:'changed',scope:'scene'})
  const observer=new VisualObserver({read:async()=>after})
  await observer.guard(before,click,{candidates:[target]})
})

test('own cursor motion is ignored by effect evidence, candidate checks and preflight', async () => {
  const before=frame(1), after=frame(2)
  const oldCursor={kind:'cursor',x:100,y:100,width:60,height:60}
  const newCursor={kind:'cursor',x:300,y:350,width:60,height:60}
  before.layers=[oldCursor]
  after.layers=[newCursor]
  paintNormalized(before.sample,layerRegion(oldCursor,bounds))
  paintNormalized(after.sample,layerRegion(newCursor,bounds))
  const click={name:'click',x:500,y:500}
  assert.equal(screenEffect(before,after,click),'unchanged')
  assert.equal(regionDiff(before,after,layerRegion(oldCursor,bounds)),0)
  assert.deepEqual(screenEvidence(before,after,click),{effect:'unchanged',scope:'none'})
  const observer=new VisualObserver({read:async()=>after})
  await observer.guard(before,click)
})

test('native raw candidate comparison masks moving cursor pixels without hiding real motion', () => {
  class RawImage {
    constructor(width,height,pixels){this.width=width;this.height=height;this.pixels=pixels}
    getSize(){return {width:this.width,height:this.height}}
    crop({x,y,width,height}){
      const pixels=Buffer.alloc(width*height*4)
      for(let row=0;row<height;row++)this.pixels.copy(pixels,row*width*4,((y+row)*this.width+x)*4,((y+row)*this.width+x+width)*4)
      return new RawImage(width,height,pixels)
    }
    resize({width,height}){
      if(width===this.width && height===this.height)return this
      const pixels=Buffer.alloc(width*height*4)
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const source=((Math.floor((y+.5)*this.height/height))*this.width+Math.floor((x+.5)*this.width/width))*4
        this.pixels.copy(pixels,(y*width+x)*4,source,source+4)
      }
      return new RawImage(width,height,pixels)
    }
    toBitmap(){return Buffer.from(this.pixels)}
  }
  const w=120,h=80
  const make=()=>new RawImage(w,h,Buffer.alloc(w*h*4))
  const paint=(raw,x0,y0)=>{
    for(let y=y0;y<y0+20;y++)for(let x=x0;x<x0+20;x++){
      const i=(y*w+x)*4
      raw.pixels[i]=raw.pixels[i+1]=raw.pixels[i+2]=255
    }
  }
  const oldCursor={kind:'cursor',x:10,y:10,width:20,height:20}
  const newCursor={kind:'cursor',x:70,y:10,width:20,height:20}
  const beforeRaw=make(), afterRaw=make()
  paint(beforeRaw,10,10)
  paint(afterRaw,70,10)
  const bounds={x:0,y:0,width:w,height:h}
  const whole={x:0,y:0,width:1000,height:1000}
  assert.ok(regionDiff({raw:beforeRaw,bounds,layers:[]},{raw:afterRaw,bounds,layers:[]},whole)>.05)
  assert.equal(regionDiff({raw:beforeRaw,bounds,layers:[oldCursor]},{raw:afterRaw,bounds,layers:[newCursor]},whole),0)
})
test('preflight checks foreground, display, target, destination and overlay',async()=>{
  const a=frame(), b=frame(2)
  assert.equal(changed(a,b,p),'')
  b.sample.fill(255,4*(45*160+80),4*(45*160+81))
  assert.equal(changed(a,b,p),'target')
  assert.equal(changed(a,b,{x:1,y:1,toX:500,toY:500}),'target')
  assert.equal(changed(a,b,{x:1,y:1}),'')
  assert.equal(changed(a,{...b,foreground:33},p),'window')
  assert.equal(changed(a,{...b,id:2},p),'window')
  assert.equal(changed(a,{...b,sample:b.sample.fill(255)},p),'target')
  assert.equal(changed(a,b,{}),'scene')
  const observer=new VisualObserver({read:async()=>({...frame(3),layers:[{kind:'checklist',x:490,y:490,width:50,height:50}]})})
  await assert.rejects(observer.guard(a,p),{code:'STALE_FRAME',reason:'overlay'})
})
test('bounded capture, single flight, forced capture and abort',async()=>{
  let n=0
  const controller=new AbortController()
  const obs=new VisualObserver({read:async()=>frame(++n),signal:controller.signal})
  assert.deepEqual(rates,{speech:3,thinking:4,moving:10,loading:10,drag:15})
  const [a,b,c]=await Promise.all([obs.take(),obs.take(),obs.take(true)])
  assert.equal(a,b)
  assert.ok(c.frame_id>b.frame_id)
  for(let i=0;i<12;i++)await obs.take()
  assert.equal(obs.history.length,6)
  assert.ok(obs.history.every(r=>!r.image && !r.raw))
  controller.abort()
  assert.equal(obs.latest,null)
  assert.equal(obs.history.length,0)
  await assert.rejects(obs.take(),{name:'AbortError'})
})
test('tool input bounds and zoom coordinates including drag destination',()=>{
  assert.equal(observationTools.length,6)
  assert.ok(validObservation('zoom_region',p))
  assert.ok(validObservation('list_windows',{}))
  assert.ok(validObservation('wait_for_change',{...p,ms:300}))
  for(const [name,args] of [['wait_for_change',{x:1}],['wait_for_change',{ms:9999}],['inspect_point',{...p,x:-1}],
    ['zoom_region',{...p,width:0}],['inspect_window',{index:0.9}],['list_windows',{pid:42}],['observe_screen',{path:'x'}]])
    assert.equal(validObservation(name,args),false)
  const r={x:100,y:300,width:400,height:200}
  assert.deepEqual(mapZoom({...p,action:'drag',space:'zoom',toX:1000,toY:0},r),{x:300,y:400,action:'drag',toX:500,toY:300})
  assert.equal(mapZoom({...p,space:'zoom'},null),null)
  assert.deepEqual(mapZoom({...p,space:'screen'},r),p)
})
test('inspect_window requires same live window and never reports password or edit field contents',async()=>{
  let pid=-1
  const n={x:2,y:2,w:90,h:32,name:'private',enabled:true}
  const o=new VisualObserver({read:async()=>frame()})
  const bridge={request:async()=>({surfaces:[{...n,handle:'77',pid}]}),
    snapshot:async()=>({nodes:[{...n,type:'Edit'},{...n,type:'Button',password:true}]})}
  const hooks=observationHooks(o,bridge,screen,()=>{})
  await hooks.inspect('list_windows',{},frame())
  const detail=await hooks.inspect('inspect_window',{index:0},frame())
  assert.equal(detail.info.controls.length,2)
  assert.ok(!JSON.stringify(detail.info).includes('private'))
  pid=-2
  assert.equal((await hooks.inspect('inspect_window',{index:0},frame())).info.unavailable,true)
})
test('grounding supports fresh visual evidence, isolated canvas and strict sensitive targets',async()=>{
  const bridge=new UiaBridge({scriptPath:'unused'})
  let nodes=null, actual=null
  const seen=[]
  bridge.snapshot=async(_,opts)=>{seen.push(opts.fresh);return nodes && {nodes}}
  bridge.point=async()=>actual
  const click=(target,retry=false,step)=>bridge.groundClick({...p,name:'click',target},frame(),screen,{inspect:true,retry,step})
  assert.equal((await click('星形')).via,'unavailable')
  assert.equal((await click('发送')).code,'MANUAL_CONFIRMATION')
  const n={x:485,y:490,w:55,h:20,enabled:true,type:'Button',name:'相邻'}
  nodes=[n]
  actual={...n,type:'Pane',name:''}
  assert.equal((await click('星形')).code,'LABEL_CONFLICT')
  assert.equal((await click('星形',true)).via,'visual-recheck')
  assert.equal(seen.at(-1),true)
  actual={...n,name:'删除'}
  assert.ok((await click('星形',true)).blocked)
  nodes=[actual]
  assert.equal((await click()).code,'MANUAL_CONFIRMATION')
  nodes=[n,{...n,x:590,name:'菜单'}]
  assert.equal((await click(undefined,false,'点击菜单')).code,'LABEL_CONFLICT')
  nodes=nodes.slice(1)
  assert.equal((await click(undefined,false,'点击菜单')).via,'plan-label')
  bridge.close()
})
