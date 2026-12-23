import test from 'node:test'
import assert from 'node:assert/strict'
import {strokeSamples,checkStroke} from '../src/agent/stroke.mjs'
import {StrokeStats,wantsDrawing} from '../src/agent/stroke-stats.mjs'
import {validateAction} from '../src/agent/action-validator.mjs'
import {normalizeModelAction} from '../src/agent/model-action.mjs'
import {screenEffect} from '../src/agent/screen-effect.mjs'
import {perform} from '../src/main/desktop.mjs'

const bounds={x:0,y:0,width:1001,height:1001}
const path={name:'draw_path',points:[[200,200],[220,180],[240,200]],smooth:true}
test('trajectory validation rejects malformed, excessive or offscreen paths',()=>{
  assert.deepEqual(normalizeModelAction({action:'draw_path',points:path.points,smooth:true}).action,path)
  assert.ok(validateAction(path,bounds).ok)
  for(const points of [[],[[1,2]],[[1,1],[1,1]],[[1,1],[NaN,1]],[[1,1],[1,1001]],[[1,1],[2,3,4]],Array(49).fill([0,1]),[[0,0],[1000,1000],[0,0],[1000,1000]]])
    assert.equal(validateAction({...path,points},bounds).ok,false)
})
test('rounded path stays inside hull, closes and checks panel along entire segment',()=>{
  const vertices=[{x:10,y:10},{x:80,y:10},{x:80,y:80},{x:10,y:10}]
  const points=strokeSamples(vertices,true)
  assert.deepEqual(points[0],points.at(-1))
  assert.ok(points.length>20 && points.every(p=>p.x>=10&&p.x<=80&&p.y>=10&&p.y<=80))
  assert.throws(()=>checkStroke(vertices,bounds,{x:40,y:4,width:12,height:12}),/panel/)
})
function desktop(t,opts={}){
  const controller=new AbortController()
  let cursor={x:0,y:0},held=false,fg=1
  const state={down:0,up:0,ink:[]}
  const input={move(p){cursor=p;if(held){
    state.ink.push(p)
    if(opts.abort)controller.abort()
    if(opts.blur)fg=2
  }},holdLeft(){held=true;state.down++;return ()=>{held=false;state.up++}}}
  const frame={bounds,id:1,time:Date.now(),foreground:1}
  const run=()=>perform(path,frame,{
    panel:{getBounds:()=>({x:800,y:800,width:100,height:100}),getNativeWindowHandle:()=>Buffer.alloc(8)},
    driver:{foreground:()=>fg,contains:()=>!opts.covered,forWindow:()=>input},
    screen:{getPrimaryDisplay:()=>frame,getCursorScreenPoint:()=>cursor},
    pointer(){},signal:controller.signal})
  return {run,state}
}
test('one continuous mouse hold produces multiple cursor samples',async t=>{
  const {run,state}=desktop(t)
  await run()
  assert.equal(state.down,1)
  assert.equal(state.up,1)
  assert.ok(state.ink.length>8)
  assert.deepEqual(state.ink.at(-1),{x:240,y:200})
})
test('Escape and focus changes release exactly once; occluded path never presses',async t=>{
  for(const opts of [{abort:true},{blur:true},{covered:true}]){
    const {run,state}=desktop(t,opts)
    await assert.rejects(run())
    assert.equal(state.up,opts.covered?0:1)
    assert.equal(state.down,state.up)
  }
})
test('background animation cannot stand in for a drawn stroke',()=>{
  const a={image:'a',sample:Buffer.alloc(160*90*4)}
  const b={image:'b',sample:Buffer.from(a.sample)}
  b.sample.fill(255,0,500)
  assert.equal(screenEffect(a,b,path),'unchanged')
  b.sample.fill(255,(18*160+31)*4,(18*160+34)*4)
  assert.equal(screenEffect(a,b,path),'changed')
})
test('drawing authorization and stroke measurements do not prescribe task stages',()=>{
  const plan=new StrokeStats(), goal='帮我随便找一个在线画图网站画一个熊猫'
  assert.ok(wantsDrawing(goal))
  for(const s of ['打开画图','找个画图网站','不要画一只熊猫','怎么画一个圆'])assert.ok(!wantsDrawing(s),s)
  for(let i=0;i<4;i++)plan.record({name:'click'},'changed')
  assert.equal(plan.strokes,0)
  plan.record(path,'unchanged')
  assert.equal(plan.ink,0)
  plan.record(path,'changed')
  assert.deepEqual(plan.describe(),{strokes:2,visibleStrokes:1})
})
