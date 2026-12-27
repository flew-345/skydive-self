import test from 'node:test'
import assert from 'node:assert/strict'
import {eligible,outline,stable,localEffect} from '../src/native/control-vision.mjs'

const click={name:'click',target:'工具',x:500,y:500}
const button=[98,86,142,114]
function frame(boxes=[button],s=1){
  const size=200*s+1
  const raw={
    getSize:()=>({width:size,height:size}),
    crop:({x,y,width,height})=>({toBitmap(){
      const buf=Buffer.alloc(width*height*4,255)
      for(let i=0;i<height;i++)for(let j=0;j<width;j++){
        const u=(x+j)/s,v=(y+i)/s
        if(boxes.some(([l,t,r,b])=>u>=l&&u<=r&&v>=t&&v<=b))
          buf.fill(20,(i*width+j)*4,(i*width+j)*4+3)
      }
      return buf
    }})
  }
  return {id:1,foreground:1,bounds:{x:0,y:0,width:201,height:201},scaleFactor:s,raw}
}

test('only named ordinary fallback clicks can move',()=>{
  assert.ok(eligible(click,'coordinates'))
  for(const via of ['label','partial','nearby','inside-editor','unavailable'])assert.ok(!eligible(click,via))
  for(const change of [{target:''},{target:'发送'},{target:'进度条'},{target:'输入框'},{button:'right'},{count:2},{x:undefined}])
    assert.ok(!eligible({...click,...change},'empty'))
})
test('bounded inset normal to the edge across capture scales',async()=>{
  for(const s of [1,1.25,1.5,2]){
    const b=await outline(frame([button],s),click)
    assert.ok(b && b.x>505 && b.x<=530 && b.y===500,JSON.stringify(b))
  }
})
test('ignore centered, outside, small, clipped, adjacent and blank regions',async()=>{
  for(const boxes of [[[80,86,120,114]],[[109,86,149,114]],[[99,99,107,107]],[[98,86,199,114]],[button,[65,86,96,114]],[]])
    assert.equal(await outline(frame(boxes),click),null,JSON.stringify(boxes))
})
test('near misses enter a single outline, including small and wide buttons',async()=>{
  for(const scale of [1,1.25,1.5,2]){
    for(const box of [[105,86,145,114],[105,92,121,108],[40,105,160,137]]){
      const b=await outline(frame([box],scale),click)
      assert.ok(b && b.gap>0 && Math.hypot(b.x-500,b.y-500)<=50.001)
      assert.ok(b.x/5>box[0] && b.x/5<box[2] && b.y/5>box[1] && b.y/5<box[3])
    }
    for(const boxes of [[[105,86,145,114],[55,86,92,114]],[[106,106,146,130]],[[98,86,138,114],[50,86,94,114]]]){
      assert.equal(await outline(frame(boxes,scale),click),null)
    }
  }
})
test('hollow compact glyphs are not filled controls',async()=>{
  for(const s of [1,1.5,2]){
    const glyph=frame([[103,90,105,110],[121,90,123,110],[103,90,123,92],[103,108,123,110]],s)
    assert.equal(await outline(glyph,click),null)
  }
})
test('recheck requires stable bounds and focus',async()=>{
  const old=frame()
  assert.equal(await stable(old,frame(),click),true)
  for(const next of [frame([]),frame([[95,86,139,114]]),{...frame(),foreground:2}])
    assert.equal(await stable(old,next,click),false)
})
test('local difference excludes unrelated changes and handles missing pixels',async()=>{
  assert.equal(await localEffect(frame(),frame([]),click),'changed')
  assert.equal(await localEffect(frame(),frame([button,[10,10,30,30]]),click),'unchanged')
  assert.equal(await localEffect(frame(),{...frame(),raw:null},click),null)
})

test('outline telemetry separates centered, nearby, distant, blank and broken crops',async()=>{
  const {outlines}=await import('../src/native/control-vision.mjs')
  for(const s of [1,2]){
    for(const [boxes,key] of [[[[80,86,120,114]],'centered'],[[[105,86,145,114]],'eligible'],[[[109,86,149,114]],'outside'],[[],'no_box']]){
      let stats
      await outlines(frame(boxes,s),click,(_,v)=>stats=v)
      if(key==='no_box')assert.equal(stats.reason,key)
      else assert.equal(stats[key],1)
      assert.ok(stats.ms>=0)
      assert.equal(stats.geometry,stats.clipped+stats.small+stats.large+stats.aspect+stats.fill)
      assert.equal(stats.contours,stats.geometry+stats.distance+stats.duplicate+stats.contrast+stats.boxes)
    }
  }
  const reasons=[]
  for(const picture of [{},{raw:{getSize(){throw Error('private')}}}]){
    assert.equal(await outlines(picture,click,(_,v)=>reasons.push(v.reason)),null)
  }
  assert.deepEqual(reasons,['no_patch','error'])
})
