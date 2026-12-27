import test from 'node:test'
import assert from 'node:assert/strict'
import {nearbyMark,routeClick} from '../src/native/icon-vision.mjs'
const action={name:'click',x:230,y:20,target:'关闭按钮'}
function photo(frameId,offsets,contrast=160,sign=1){
  const w=2880,h=1920
  const ox=Math.round((w-1)*action.x/1000),oy=Math.round((h-1)*action.y/1000)
  return {id:1,frameId,foreground:11,visualGeneration:4,scaleFactor:2,
    bounds:{width:1440,height:960,x:0,y:0},
    raw:{getSize:()=>({width:w,height:h}),crop:({x,y,width,height})=>({toBitmap(){
      const b=Buffer.alloc(width*height*4,215)
      for(const offset of offsets)for(let j=-9;j<=9;j++)for(let i=-9;i<=9;i++){
        const u=i+ox-x+offset*2*sign,v=j+oy-y
        if(Math.abs(Math.abs(i)-Math.abs(j))>1||u<0||u>=width||v<0||v>=height)continue
        b.fill(215-contrast,(v*width+u)*4,(v*width+u)*4+3)
      }
      return b
    }})}}
}
const decide=(fn,frame,retry=false,a=action)=>fn(a,frame,async()=>({via:'model',action:a}),()=>{},undefined,()=>[],retry)
test('DS6 first click unchanged. Three stable observations recover a newly requested repeat',async()=>{
  let cases=0
  for(const contrast of [75,120,180])for(const sign of [-1,1])for(const offset of [10.5,11,12,14,15,16]){
    const [a,b,c]=[1,2,3].map(i=>photo(i,[offset],contrast,sign))
    const mark=nearbyMark(a,b,action)
    assert.ok(mark)
    const next={...action,target:'图形右侧关闭按钮'}
    assert.equal((await decide(routeClick,a)).via,'model')
    const r=await decide(routeClick,c,mark,next)
    assert.equal(r.via,'icon')
    assert.equal(r.action.x,mark.x)
    cases++
  }
  assert.equal(cases,36)
})
test('no old location borrowed for a moved, absent or ambiguous shape',async()=>{
  const a=photo(1,[15]),b=photo(2,[15])
  const mark=nearbyMark(a,b,action)
  for(const points of [[],[16],[13],[15,-14],[15,-22],[17],[-15]]){
    const f=photo(3,points)
    assert.equal(nearbyMark(a,f,action),undefined)
    assert.equal((await decide(routeClick,f,mark)).via,'model')
  }
  assert.equal(nearbyMark(a,{...b,foreground:12},action),undefined)
  assert.equal(nearbyMark(a,{...b,visualGeneration:6},action),undefined)
  assert.equal(nearbyMark(a,b,{...action,button:'right'}),undefined)
})
test('a genuine near candidate still gets normal DS6 treatment after a scene change',async()=>{
  const mark=nearbyMark(photo(1,[15]),photo(2,[15]),action)
  const frame=photo(3,[-6])
  const r=await decide(routeClick,frame,mark)
  assert.equal(r.via,'icon')
  assert.ok(r.action.x<action.x)
})
