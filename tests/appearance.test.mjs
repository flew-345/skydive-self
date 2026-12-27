import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compareRegions} from '../src/main/appearance.mjs'

// Synthetic colored patterns with a constant rim. No controls or text.
function page(boxes){
  const width=400,height=250,bytes=Buffer.alloc(width*height*4,15)
  for(const [x,y,w,h,seed=0,shift=0] of boxes){
    for(let v=0;v<h;v++)for(let u=0;u<w;u++){
      const p=((v+y)*width+x+u)*4
      bytes.writeUInt32LE(0xffffffff,p)
      if(Math.min(u,w-u-1,v,h-v-1)<3)continue
      for(let c=0;c<3;c++){
        const pattern=Math.sin((1+seed%5)*u/w*6+seed+c)*Math.cos(v/h*4+c)
        bytes[p+c]=seed<0?100+c*60:Math.min(255,Math.max(0,120+pattern*104+shift))
      }
    }
  }
  return {width,height,bytes}
}
test('a relocated graphic produces rectangles only. Unknown matches never issue commands',()=>{
  const empty=page([])
  for(let i=0;i<24;i++){
    const from=page([[80,60,180,120,i]])
    const dest=[275,50,90,60,i]
    const input=page([[30,150,90,60,i+6],dest])
    const r=compareRegions(from,input)
    assert.equal(r.status,'similar')
    assert.deepEqual(Object.keys(r),['status','from','to'])
    assert.equal(r.to.length,4)
    assert.ok(Math.abs((r.to[0]+r.to[2])/2-800)<6)
    assert.ok(Math.abs((r.to[1]+r.to[3])/2-320)<6)
    assert.equal(compareRegions(from,empty).status,'missing')
    assert.equal(compareRegions(from,from).status,'static')
    assert.equal(compareRegions(from,page([dest,[30,150,90,60,i]])).status,'ambiguous')
    assert.equal(compareRegions(from,page([[275,50,90,60,i,55]])).status,'weak')
    assert.notEqual(compareRegions(from,page([[30,150,90,60,i+6]])).status,'similar')
  }
})
test('uniform color alone, wrong data size and blank frames are not identity evidence',()=>{
  const a=page([[80,60,180,120,-1]])
  const b=page([[180,40,90,60,-1]])
  assert.equal(compareRegions(a,b).status,'missing')
  assert.equal(compareRegions({...a,bytes:Buffer.alloc(16)},b).status,'missing')
})
