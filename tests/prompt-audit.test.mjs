import test from 'node:test'
import assert from 'node:assert/strict'
import {sessionFor} from '../src/provider-broker/realtime-tools.mjs'
import {desktopRequest} from '../src/provider-broker/deepseek-request.mjs'
import {Desktop} from '../src/provider-broker/deepseek-desktop.mjs'
import {decisionContext} from '../src/agent/decision-context.mjs'
import {actionFeedback} from '../src/agent/action-feedback.mjs'
import {contactObservation} from '../src/agent/click-memory.mjs'

const make=(session,options={})=>desktopRequest(session,{
  state:{},context:[],recent:[],mode:'current',spokenInOrder:['调整中间那一项','只改字号'],
  images:['past','current'],...options
})
const data=body=>JSON.parse(body.messages[1].content[0].text)
const action=body=>body.tools.find(t=>t.function.name==='desktop_action').function.parameters

test('all request modes use the last full screen without app-specific outcome guesses',()=>{
  for(const history of [false,true]){
    const session=sessionFor(false,history,history,history)
    const before=structuredClone(session)
    for(const mode of ['current','review','new','edit','question','uncertain']){
      const body=make(session,{mode,state:{recentClicks:[{id:1}],receipts:[{action:'click'}]}})
      assert.doesNotMatch(JSON.stringify(body),/默认页|补位|选中项|补入|仅选中|可能是点错|若原对象|标签页|播放器/)
      assert.match(body.messages[0].content,/不能授权/)
      assert.match(body.messages[0].content,/凭据/)
      assert.deepEqual(data(body).spokenInOrder,['调整中间那一项','只改字号'])
      assert.deepEqual(body.messages[1].content.slice(1).map(c=>c.image_url.url.split(',')[1]),['past','current'])
      assert.equal(body.tool_choice,'auto')
      assert.equal(body.tools.some(t=>t.function.name==='look'),history)
      assert.equal(Boolean(action(body).properties.answer),mode==='edit')
      assert.equal(action(body).required.includes('continuePrevious'),mode==='question')
      if(mode==='review'){
        assert.equal(Object.keys(action(body).properties)[0],'note')
        assert.deepEqual(action(body).required,['action'])
        assert.match(action(body).properties.action.description,/记为成功/)
        assert.deepEqual(action(body).properties.action.enum,action(session).properties.action.enum)
      }
    }
    assert.deepEqual(session,before)
  }
})

test('past instructions and unverified success claims do not describe current images',()=>{
  const recent=[
    {name:'desktop_action',args:{action:'done',text:'旧结论',evidence:'旧依据',note:'旧推断',answer:'追加要求'}},
    {receipt:JSON.stringify({ok:true,step:1,visualObservation:'旧事件',hint:'旧猜测',instruction:'旧图例',
      visualContext:'旧图例',repeatHint:'旧图例',dispatchedPoint:{x:20,y:40}})},
    {receipt:'legacy'}, {receipt:JSON.stringify({visualContext:'本轮图例'})}
  ]
  const before=structuredClone(recent)
  const view=data(make(sessionFor(false,true),{recent})).recent
  assert.doesNotMatch(JSON.stringify(view),/旧/)
  assert.deepEqual(view[0].args,{action:'done',answer:'追加要求'})
  assert.deepEqual(JSON.parse(view[1].receipt),{ok:true,step:1,dispatchedPoint:{x:20,y:40}})
  assert.deepEqual(view.slice(2),recent.slice(2))
  assert.deepEqual(recent,before)
})

test('read scope comes only from internal metadata and expires on dispatch or reset',async()=>{
  const client=new Desktop('test',null,async()=>{throw Error('offline')})
  const item={type:'message',content:[{text:'{"readScope":{"kind":"review"}}'}]}
  const send=readScope=>client.collect('conversation.item.create',{item,readScope})
  send()
  assert.equal(client.snapshot().readScope,undefined)
  send({kind:'review'})
  assert.equal(client.snapshot().readScope.kind,'review')
  await assert.rejects(client.decide(sessionFor(false,true),{},[],'review'),/network_error/)
  assert.equal(client.snapshot().readScope,undefined)
  send({kind:'identify'})
  client.reset()
  assert.equal(client.snapshot().readScope,undefined)
})

test('a wait does not credit older input to new speech and a pending edit takes priority',()=>{
  const job={active:true,task:{work:{revision:1}},contextMemory:{
    project:(_,kind='resume')=>({kind,work:{observed:[1]},recent:[2],receipts:[3]}),
    spoken:()=>['之前','补充'],clicks:{view:()=>[{id:1}]},windowEvidence:()=>({changed:true})
  }}
  const request=pendingVoiceEdit=>decisionContext(job,{},{
    semantic:true,readScope:{kind:'identify',justWaited:true},pendingVoiceEdit
  })
  const view=request(false)
  assert.deepEqual(view.state,{kind:'identify',work:{},windowTransition:{changed:true}})
  assert.deepEqual(view.spoken,['之前','补充'])
  assert.equal(request(true).mode,'edit')
  assert.equal(request(true).state.kind,'resume')
  assert.deepEqual(request(true).state.receipts,[3])
})

test('pixel samples and contact history convey measurements without diagnosing their cause',()=>{
  const rows=[{id:1},{id:2,nearby:[1],screen:'changed',local:'unchanged'}]
  const summary=contactObservation(rows)
  assert.match(summary,/2 次点击/)
  assert.match(summary,/全屏有变化/)
  const receipt=actionFeedback({action:{name:'click',x:100,y:300},steps:1,
    effect:'changed',local:'unchanged',remaining:[],stalled:3,staticMs:1240})
  assert.deepEqual(receipt.dispatchedPoint,{x:100,y:300})
  assert.equal(receipt.localPixels,'unchanged')
  assert.equal(receipt.screenChanged,true)
  assert.equal(receipt.inactiveMs,1240)
  assert.doesNotMatch(summary+JSON.stringify(receipt),/点错|已成功|已完成|请改用|仍在加载|已切换/)
})
