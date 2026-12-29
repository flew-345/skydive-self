import test from 'node:test'
import assert from 'node:assert/strict'
import {uniqueTextPoint} from '../src/native/text-location.mjs'
import {normalizeModelAction} from '../src/agent/model-action.mjs'
import {validateAction} from '../src/agent/action-validator.mjs'
import {diagnose} from '../src/agent/recovery.mjs'

test('OCR requires an exact, unique non-sensitive label',()=>{
  const line={words:[{text:'收',x:10,y:10,w:10,h:10},{text:'藏',x:20,y:10,w:10,h:10}]}
  const read=(lines,target='收藏')=>uniqueTextPoint({width:200,height:100,lines},target)
  assert.deepEqual(read([line]),{x:100,y:150})
  assert.equal(read([line,line]),null)
  assert.equal(read([line],'收藏夹'),null)
  assert.equal(read([{words:[{text:'支付',x:5,y:5,w:10,h:10}]}],'支付'),null)
})
test('normalize decimal strings, retain strict range and field diagnostics',()=>{
  for(const [x,detail] of [['1001','x_range'],['10%','x_type'],[null,'x_missing'],[[10,20],'x_array']]){
    const {action}=normalizeModelAction({action:'click',x,y:30})
    assert.equal(validateAction(action,{width:400,height:200}).ok,false)
    assert.equal(diagnose(action).detail,detail)
  }
  const {action}=normalizeModelAction({action:'drag',x:['1','2'],toX:['30','40']})
  assert.deepEqual(action,{name:'drag',x:1,y:2,toX:30,toY:40})
})

import {WorkState} from '../src/agent/work-state.mjs'
test('arbitrary constraints protect content entry, including after address focus',()=>{
 const w=new WorkState()
 w.define([{goal:'仅在项目甲中操作',check:'项目甲面板可见'}],'项目甲')
 const typing={name:'type',text:'受限资料'}
 assert.equal(w.allowsInput('其他面板可见',typing),false)
 assert.equal(w.allowsInput('项目甲',typing),false)
 assert.equal(w.allowsInput('项目甲面板输入框已聚焦',typing),true)
 w.dispatched({name:'key',key:'CTRL+L'})
 assert.equal(w.allowsInput('项目甲面板输入框已聚焦',typing),false)
 assert.equal(w.allowsInput('',{name:'type',text:'https://example.com/?query=secret'}),false)
})
test('review requires unique complete evidence and revision invalidates it',()=>{
 const w=new WorkState()
 const spec=[{goal:'来源',check:'页面可见'},{goal:'结果',check:'数值正确'}]
 assert.throws(()=>w.define([]))
 w.define(spec)
 assert.throws(()=>w.define(spec.slice(0,1)))
 const a={id:1,state:'met',evidence:'页面标题正确'},b={...a,id:2,evidence:'显示要求的值'}
 for(const rows of [[a],[a,a],[a,{...b,id:3}],[a,{...b,evidence:'操作成功'}],[a,{...b,state:'yes'}]])
   assert.equal(w.evaluate(rows,true),null)
 w.update(w.evaluate([a,{...b,state:'unknown'}],true))
 assert.deepEqual(w.pending,['结果'])
 w.update(w.evaluate([b]))
 assert.ok(w.satisfied)
 w.supplement('仅限甲组')
 assert.equal(w.satisfied,false)
 assert.deepEqual(w.checks,[])
 assert.deepEqual(w.view().changes,['仅限甲组'])
})
