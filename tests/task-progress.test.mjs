import test from 'node:test'
import assert from 'node:assert/strict'
import { TaskProgress, requestsAction, repeatedOrderedClick } from '../src/agent/task-progress.mjs'
import { screenEffect } from '../src/agent/screen-effect.mjs'

test('only explicitly unique named clicks with a grounded result veto repeats',()=>{
  const goal='依次点击甲、乙、丙。'
  const action={name:'click',target:'乙'}
  const prior={...action,grounding:'label',effect:'changed'}
  assert.ok(repeatedOrderedClick(goal,[prior],action))
  assert.ok(!repeatedOrderedClick(goal,[{...prior,effect:'unchanged'}],action))
  assert.ok(!repeatedOrderedClick(goal,[{...prior,grounding:'coordinates'}],action))
  assert.ok(!repeatedOrderedClick('依次点击甲、乙、乙。',[prior],action))
  assert.ok(!repeatedOrderedClick('点击两次乙',[prior],action))
})

test('transcription can veto early success without turning a question into an action',()=>{
  assert.equal(requestsAction('请帮我打开记事本'),true)
  assert.equal(requestsAction('怎么打开记事本？'),false)
  assert.equal(requestsAction('请问怎么打开记事本？'),false)
  const task=new TaskProgress()
  assert.match(task.issue('打开记事本'),/尚未/)
  assert.equal(task.issue('什么是记事本？'),'')
})

test('ordered evidence survives focus clicks, partial completion and a late transcript',()=>{
  const task=new TaskProgress()
  task.launch('输入甲、换行、输入乙')
  task.record({name:'click'},'changed')
  task.record({name:'type',text:'甲'},'changed')
  assert.deepEqual(task.remaining(''),['换行','输入'])
  const goal='打开记事本，输入甲，换行，再输入乙'
  assert.deepEqual(task.remaining(goal),['换行','输入'])
  task.record({name:'key',key:'ENTER'},'changed')
  task.record({name:'type',text:'乙'},'changed')
  assert.equal(task.issue(goal),'')
  const combined=new TaskProgress()
  combined.launch('')
  combined.record({name:'type',text:'甲\r\n乙'},'changed')
  assert.equal(combined.issue(goal),'')
  assert.ok(!JSON.stringify(combined).includes('甲'))
})

test('movement cannot erase a missed click, a delayed page can resolve it, copy is invisible',()=>{
  const task=new TaskProgress()
  task.record({name:'click'},'unchanged')
  task.record({name:'move'},'changed')
  assert.ok(task.issue('点击详情'))
  task.record({name:'wait'},'changed')
  assert.equal(task.issue('点击详情'),'')
  task.record({name:'key',key:'CTRL+C'},'unchanged')
  assert.equal(task.issue('复制'),'')
})

test('local thumbnail ignores corner noise while retaining a change near the target',()=>{
  const frame = {image:'a',sample:Buffer.alloc(160*90*4),foreground:1}
  const next = {...frame,image:'b',sample:Buffer.from(frame.sample)}
  const click = {name:'click',x:500,y:500}
  next.sample.fill(255,0,32)
  assert.equal(screenEffect(frame,next,click),'unchanged')
  const offset=(45*160+80)*4
  next.sample.fill(255,offset,offset+12)
  assert.equal(screenEffect(frame,next,click),'changed')
  assert.equal(screenEffect(frame,{image:'b'},click),'unknown')
  assert.equal(screenEffect(frame,{...frame,foreground:2},click),'changed')
})

test('ordered clicks reject early completion without exposing item names or converting speech to input',()=>{
  const task=new TaskProgress()
  const goal='请在这个页面依次点击北京、上海、杭州、南京、成都、武汉、长沙、广州，全部点完就停。'
  for(let i=0;i<7;i++)task.record({name:'click'},'changed')
  assert.match(task.issue(goal),/7\/8/)
  assert.doesNotMatch(task.issue(goal),/广州/)
  task.record({name:'click'},'changed')
  assert.equal(task.issue(goal),'')
  assert.equal(new TaskProgress().issue('怎么依次点击甲、乙、丙？'),'')
})

test('a missed click with only remote animation is weak evidence and wait cannot upgrade it',()=>{
  const task=new TaskProgress(), goal='点击月亮按钮'
  task.record({name:'click'},'changed',{scope:'scene'})
  assert.equal(task.last.weak,true)
  assert.match(task.issue(goal),/目标区域以外/)
  task.record({name:'wait'},'changed',{scope:'scene'})
  assert.match(task.issue(goal),/目标区域以外/)
  task.record({name:'wait'},'changed',{scope:'target'})
  assert.equal(task.issue(goal),'')
  const unknown=new TaskProgress()
  unknown.record({name:'click'},'unknown',{scope:'unknown'})
  assert.match(unknown.issue(goal),/尚未确认点击/)
  assert.equal(unknown.issue(''),'')
})

test('unrelated animation over the virtual cursor cannot make a click look effective',()=>{
  const bounds={x:0,y:0,width:1001,height:1001}
  const before={image:'a',sample:Buffer.alloc(160*90*4),foreground:1,bounds}
  const after={...before,image:'b',sample:Buffer.from(before.sample),layers:[{kind:'cursor',x:500,y:500,width:60,height:60}]}
  const paint=(buffer,layer)=>{
    const left=Math.floor(layer.x*159/1000), right=Math.floor((layer.x+layer.width)*159/1000)+1
    const top=Math.floor(layer.y*89/1000), bottom=Math.floor((layer.y+layer.height)*89/1000)+1
    for(let y=top;y<bottom;y++) for(let x=left;x<right;x++) buffer[(y*160+x)*4]=255
  }
  paint(after.sample,after.layers[0])
  assert.equal(screenEffect(before,after,{name:'click',x:500,y:500}),'unchanged')
})
