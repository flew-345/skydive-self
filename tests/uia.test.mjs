import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeControlLabel, pickControl, pickNearestControl, UiaBridge } from '../src/native/uia.mjs'

test('normalizes accessible labels across case, width and punctuation', () => {
  assert.equal(normalizeControlLabel('  Save  note！'), 'savenote')
  assert.equal(normalizeControlLabel('保存 (S)'), '保存s')
})

test('prefers an interactive control when the same label exists on a container and a button', () => {
  const nodes = [
    { name: 'Save note', type: 'Pane', x: 100, y: 100, w: 220, h: 90, enabled: true },
    { name: 'Save note', type: 'Button', x: 110, y: 110, w: 90, h: 40, enabled: true },
    { name: 'Cancel', type: 'Button', x: 320, y: 110, w: 90, h: 40, enabled: true },
  ]
  assert.equal(pickControl(nodes, 'Save note', { x: 190, y: 130 }), nodes[1])
})

test('picks the nearest duplicate and rejects weak or disabled matches', () => {
  const nodes = [
    { name: 'Read review', type: 'Hyperlink', x: 50, y: 300, w: 100, h: 30, enabled: true },
    { name: 'Read review', type: 'Hyperlink', x: 50, y: 520, w: 100, h: 30, enabled: true },
    { name: 'Read review', type: 'Hyperlink', x: 50, y: 700, w: 100, h: 30, enabled: false },
  ]
  assert.equal(pickControl(nodes, 'Read review', { x: 60, y: 525 }), nodes[1])
  assert.equal(pickControl([{ name: 'Read review', type: 'Hyperlink', x: 0, y: 0, w: 50, h: 20, enabled: false }], 'Read review', { x: 0, y: 0 }), null)
  assert.equal(pickControl(nodes, 'Something else', { x: 100, y: 100 }), null)
})

test('accepts a label prefix on the target control only', () => {
  const node = { name: 'Save note button', type: 'Button', x: 0, y: 0, w: 100, h: 40, enabled: true }
  assert.equal(pickControl([node], 'Save note', { x: 10, y: 10 }), node)
  assert.equal(pickControl([node], 'Save', { x: 10, y: 10 }), node)
  assert.equal(pickControl([node], 'note', { x: 10, y: 10 }), null)
})

test('prefetch caches a snapshot for the same foreground window only', async () => {
  const bridge = new UiaBridge({ scriptPath: 'unused' })
  let calls = 0
  bridge.request = async payload => {
    calls++
    return { id: payload.id, ok: true, nodes: [{ name: '保存', type: 'Button', x: 10, y: 20, w: 80, h: 30, enabled: true }] }
  }
  await bridge.prefetch(42)
  const same = await bridge.snapshot(42)
  assert.equal(calls, 1)
  assert.equal(same.nodes[0].name, '保存')
  await bridge.snapshot(43)
  assert.equal(calls, 2)
  bridge.close()
})

test('nearest-control fallback snaps a small miss to a compact button but ignores text editors', () => {
  const button = { name: '关闭', type: 'Button', x: 100, y: 100, w: 30, h: 30, enabled: true }
  const editor = { name: '正文', type: 'Edit', x: 0, y: 0, w: 600, h: 400, enabled: true }
  assert.equal(pickNearestControl([editor, button], { x: 140, y: 115 }, 32), button)
  assert.equal(pickNearestControl([editor], { x: 100, y: 100 }, 32), null)
  assert.equal(pickNearestControl([button], { x: 200, y: 200 }, 32), null)
})

test('click grounding respects explicit conflicts, DPI, nearby ambiguity and high-impact labels', async () => {
  const bridge = new UiaBridge({scriptPath:'unused'})
  const frame = {foreground:1,bounds:{x:0,y:0,width:1001,height:1001},scaleFactor:2}
  const screen = {dipToScreenPoint:({x,y})=>({x:x*2,y:y*2}),screenToDipPoint:({x,y})=>({x:x/2,y:y/2})}
  const button = {name:'详情',type:'Button',x:200,y:200,w:60,h:60,enabled:true}
  const query = async (nodes,target,x=140) => {
    bridge.snapshot = async () => nodes && {nodes}
    return bridge.groundClick({name:'click',target,x,y:115},frame,screen)
  }
  const save = {...button,name:'保存'}
  const grounded=await query([button])
  assert.equal(grounded.action.x,115)
  assert.deepEqual(grounded.region,{x:100,y:100,width:30,height:30})
  assert.equal((await query([button,{...button,x:300}])).action.x,140)
  assert.equal((await query([{...button,w:1000}])).action.x,140)
  assert.equal((await query([save])).action.x,140)
  assert.equal((await query([save],'保存')).action.x,115)
  assert.equal((await query([save],'另存为')).blocked,true)
  assert.equal((await query([save],undefined,110)).blocked,true)
  assert.equal((await query([save],'保存为')).blocked,true)
  assert.equal((await query(null,'删除')).blocked,true)
  assert.equal((await query(null,'详情')).via,'unavailable')
  bridge.close()
})

test('between rows, snap a small clear miss but leave ties, sensitive neighbours and incomplete scans alone',async()=>{
  const bridge=new UiaBridge({scriptPath:'unused'})
  const frame={foreground:1,bounds:{x:0,y:0,width:1001,height:1001},scaleFactor:2}
  const screen={dipToScreenPoint:({x,y})=>({x:x*2,y:y*2}),screenToDipPoint:({x,y})=>({x:x/2,y:y/2})}
  const first={name:'成都',type:'Button',x:200,y:200,w:60,h:60,enabled:true}
  const second={...first,name:'武汉',y:316}
  const run=async(y,other=second,truncated=false)=>{
    bridge.snapshot=async()=>({nodes:[other,first],truncated})
    return (await bridge.groundClick({name:'click',x:115,y},frame,screen)).action.y
  }
  assert.equal(await run(136),115)
  assert.equal(await run(144),144)
  assert.equal(await run(136,{...second,name:'删除'}),136)
  assert.equal(await run(136,second,true),136)
  assert.equal(await run(139),139)
  bridge.close()
})

test('label alone requires one exact visible enabled low-risk button and a complete snapshot',async()=>{
  const bridge=new UiaBridge({scriptPath:'unused'})
  const frame={foreground:1,bounds:{x:0,y:0,width:1001,height:1001}}
  const screen={screenToDipPoint:p=>p}
  const n={name:'蓝莓',type:'Button',x:100,y:100,w:40,h:24,enabled:true}
  async function locate(nodes,options={},truncated=false){
    bridge.snapshot=async(hwnd,opts)=>{assert.ok(opts.fresh);return {nodes,truncated}}
    return bridge.groundClick({name:'click',target:'蓝莓',...options},frame,screen)
  }
  const labelled=await locate([n])
  assert.equal(labelled.action.x,120)
  assert.deepEqual(labelled.region,{x:100,y:100,width:40,height:24})
  for(const nodes of [[],[n,n],[{...n,name:'蓝莓果汁'}],[{...n,enabled:false}],[{...n,type:'Edit'}],[{...n,x:1200}]]){
    assert.equal((await locate(nodes)).blocked,true)
  }
  assert.equal((await locate([n],{},true)).blocked,true)
  assert.equal((await locate([n],{count:2})).blocked,true)
  assert.equal((await locate([{...n,name:'发送'}],{target:'发送'})).blocked,true)
  bridge.close()
})

test('focus verification matches the clicked control and rejects password/unconfirmed focus',async()=>{
  const bridge=new UiaBridge({scriptPath:'unused'})
  const frame={foreground:1,bounds:{x:0,y:0,width:1001,height:1001},scaleFactor:1}
  const screen={dipToScreenPoint:p=>p}
  const anchor={x:500,y:500,bounds:frame.bounds,scaleFactor:1}
  bridge.focus=async()=>({ok:true,found:true,control:{type:'Edit',x:400,y:400,w:200,h:100,enabled:true,isPassword:false}})
  assert.equal((await bridge.verifyFocus({name:'type',text:'x'},frame,anchor,screen)).ok,true)
  bridge.focus=async()=>({ok:true,found:true,control:{type:'Edit',x:400,y:400,w:200,h:100,enabled:true,isPassword:true}})
  const blocked=await bridge.verifyFocus({name:'type',text:'x'},frame,anchor,screen)
  assert.equal(blocked.ok,false)
  assert.equal(blocked.kind,'password')
  bridge.focus=async()=>({ok:true,found:false})
  const direct=await bridge.verifyFocus({name:'type',text:'x'},frame,null,screen)
  assert.equal(direct.ok,true)
  assert.equal(direct.verified,false)
  bridge.close()
})
