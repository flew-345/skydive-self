import test from 'node:test'
import assert from 'node:assert/strict'
import {prepareClick,prepareRail} from '../src/main/prepare-click.mjs'
import {routeClick} from '../src/native/icon-vision.mjs'
import {UiaBridge} from '../src/native/uia.mjs'

const frame={id:1,foreground:4321,time:1,bounds:{x:0,y:0,width:1001,height:1001}}
const proposal={name:'click',target:'面板',x:500,y:500}
const screen={dipToScreenPoint:p=>p,screenToDipPoint:p=>p}

test('a failed UIA provider does not retract a contour',async()=>{
  const result=await routeClick(proposal,frame,()=>{throw Error('offline')},()=>{},undefined,
    async()=>[{x:506,y:504,canSnap:true,margin:1}])
  assert.equal(result.via,'cv')
  assert.equal(result.action.x,506)
})
test('a slow accessibility provider cannot amend an already resolved point',async()=>{
  const pending=Promise.withResolvers(),events=[]
  const uia={snapshot:()=>pending.promise,resolveClick:()=>null}
  const result=await prepareClick(proposal,frame,uia,screen,e=>events.push(e))
  assert.ok(events.includes('vision_timeout'))
  const size=events.length
  pending.resolve({nodes:[]})
  await Promise.resolve()
  assert.deepEqual(result.action,proposal)
  assert.equal(events.length,size)
})
test('ambiguity and missing evidence leave a concrete proposal intact',async()=>{
  for(const result of [undefined,{blocked:true},{via:'label',action:{...proposal,x:NaN}}]){
    const uia={snapshot:async()=>null,resolveClick:()=>result}
    assert.deepEqual((await prepareClick(proposal,frame,uia,screen)).action,proposal)
  }
})
test('no valid coordinates and no unique match do not manufacture an input',async()=>{
  assert.equal((await prepareClick({name:'click',target:'面板'},frame,null,screen)).action,undefined)
})
test('a real label can refine the point in one pass without changing the button',async()=>{
  const bridge=new UiaBridge({scriptPath:'unused'})
  let calls=0
  bridge.snapshot=async()=>{calls++;return {nodes:[{type:'Button',name:'面板',x:500,y:490,w:20,h:20,enabled:true}]}}
  const result=await prepareClick(proposal,frame,bridge,screen)
  assert.equal(calls,1)
  assert.equal(result.action.x,510)
  assert.equal(result.via,'label')
})
test('missing, replaced or unreadable rail samples cannot change a chosen point',async()=>{
  for(const sample of [frame,{...frame,foreground:789},undefined]){
    const p={x:400,y:350}
    assert.equal(await prepareRail(p,frame,async()=>sample),p)
  }
})

test('missing UIA slider data cannot prevent visual rail positioning',async()=>{
  const action={...proposal,percent:67}
  const bridge={snapshot:async()=>({}),resolveClick:()=>({action,via:'model'})}
  assert.deepEqual(await prepareClick(action,frame,bridge,screen),{action,via:'track-visual'})
})
