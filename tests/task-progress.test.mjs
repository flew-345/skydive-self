import test from 'node:test'
import assert from 'node:assert/strict'
import { TaskProgress, requestsAction } from '../src/agent/task-progress.mjs'
import { screenEffect } from '../src/agent/screen-effect.mjs'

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

test('launch is not the destination and speech can arrive late',()=>{
  const task=new TaskProgress()
  task.launch('','默认浏览器')
  assert.equal(task.issue('打开浏览器'),'')
  assert.ok(task.issue('请帮我打开B站网页版',true))
  assert.deepEqual(task.remaining('帮我打开B站网页版然后搜索音乐并播放第一个视频'),['核对启动后的最终目标'])
  task.work.define([{goal:'播放',check:'目标内容处于播放状态'}])
  task.record({name:'type',text:'音乐'},'changed')
  task.record({name:'key',key:'ENTER'},'changed')
  assert.deepEqual(task.remaining('打开网页然后搜索音乐并播放第一个视频'),['播放'])
})
test('compound commands retain later edits and clipboard goals',()=>{
  const task=new TaskProgress()
  task.launch('','记事本')
  assert.deepEqual(task.remaining('打开记事本输入你好再保存'),['输入','保存'])
  task.record({name:'key',key:'CTRL+C'},'unchanged')
  assert.deepEqual(task.remaining('帮我把文件复制然后粘贴'),['粘贴'])
  assert.ok(task.issue('复制然后粘贴',true))
  task.work.define([{goal:'切换',check:'蓝牙状态可见'}])
  assert.deepEqual(task.remaining('打开设置然后切换到蓝牙'),['切换'])
})
