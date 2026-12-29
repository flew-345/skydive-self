import test from 'node:test'
import assert from 'node:assert/strict'
import {perform} from '../src/main/desktop.mjs'

// Four glide intervals, so the last precommit sample can echo an actual
// intermediate point. No screen reads or input leave this fake driver.
async function simulate(name,fault){
  const frame={id:1,foreground:2,time:Date.now(),scaleFactor:1,bounds:{x:0,y:0,width:1001,height:1001}}
  const positions=[{x:90,y:110}],sent=[]
  const cancel=new AbortController()
  let reads=0,diagnostic
  const driver={
    foreground:()=>2,forWindow:()=>({move:p=>positions.push(p),click:()=>sent.push('click'),scroll:()=>sent.push('scroll')}),
    cursor(){
      if(positions.length!==(fault==='origin'?2:4))return positions.at(-1)
      if(++reads===1){
        if(fault==='outside')return {x:5,y:86}
        if(fault==='cancel')cancel.abort()
        return positions.at(-2)
      }
      return fault==='lag'?positions.at(-1):positions.at(-2)
    }
  }
  const opts={driver,screen:{getPrimaryDisplay:()=>frame,getCursorScreenPoint:()=>positions.at(-1)},
    panel:{getNativeWindowHandle:()=>Buffer.alloc(8),getBounds:()=>({x:800,y:800,width:20,height:20})},
    signal:cancel.signal,diagnostic:d=>{diagnostic=d},pointer(){}}
  const result=perform({name,x:590,y:110,dy:100},frame,opts)
  if(fault==='lag')await result
  else await assert.rejects(result,fault==='cancel'?{name:'AbortError'}:/User takeover/)
  assert.equal(diagnostic.cursorReread===true,!['origin','outside'].includes(fault))
  assert.equal(diagnostic.delivery,fault==='lag'?'sent':'not_sent')
  assert.deepEqual(sent,fault==='lag'&&name!=='move'?[name]:[])
  assert.equal(positions.length,fault==='lag'?5:fault==='origin'?2:4)
  if(fault==='lag'){
    assert.equal(reads,2)
    assert.equal(diagnostic.cursorCaughtUp,true)
    assert.equal(diagnostic.moveStep,3)
    assert.deepEqual(positions.at(-1),{x:590,y:110})
  }
}
for(const name of ['move','scroll','click']){
  test(name+' allows one passive exact echo and never replays input',async()=>{
    for(const fault of ['lag','outside','persistent','origin','cancel'])await simulate(name,fault)
  })
}
