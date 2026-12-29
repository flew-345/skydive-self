import test from 'node:test'
import assert from 'node:assert/strict'
const base='../src/'
const {TurnContext}=await import(base+'agent/turn-context.mjs')
const {contactObservation}=await import(base+'agent/click-memory.mjs')
const {selectContext}=await import(base+'main/visual-context.mjs')
const {VisionFeed}=await import(base+'main/vision-feed.mjs')
const {VisualTimeline}=await import(base+'main/visual-timeline.mjs')
const {QwenTurn}=await import(base+'provider-broker/qwen.mjs')
const frame=frameId=>({id:1,foreground:421985,visualGeneration:1,frameId,scaleFactor:2,
  bounds:{width:1440,height:960,x:0,y:0},time:frameId*90,raw:{}})
const click={name:'click',x:230,y:20,target:'关闭按钮'}
for(const status of ['gone','hidden','minimized','present','unknown'])test('window evidence: '+status,()=>{
  const ctx=new TurnContext(),before=frame(1),after={...frame(3),foreground:653782,visualGeneration:2}
  ctx.receipt({before,issuedAt:0,requestId:13},click,{},null,1,after,h=>{
    assert.equal(h,before.foreground)
    if(status==='unknown')throw Error('unavailable')
    return status
  })
  const w=ctx.windowEvidence({...after,frameId:4},1)
  assert.equal(w.previous,status)
  assert.doesNotMatch(JSON.stringify(w),/421985|653782/)
  assert.equal(ctx.windowEvidence(before,1),undefined)
  assert.equal(ctx.windowEvidence(after,2),undefined)
  assert.equal(ctx.windowEvidence({...after,visualGeneration:3},1),undefined)
  ctx.receipt({before:after,issuedAt:3,requestId:14},click,{},null,1,after)
  assert.equal(ctx.windowEvidence(after,1),undefined)
})
test('inferred glyph gets paired evidence with a late event',()=>{
  const owner={},current=frame(573),before=frame(556),reference=frame(543)
  const feed={owner,latest:current,record:true,memory:{generation:1,maxAge:12000,samples:[{frameId:560,at:50400,packet:Buffer.from('after')}]},
    timeline:{bookmark:{reference:573,ids:[560]}}}
  const data={current,before,reference,action:click,effect:'changed',grounding:'model'}
  for(const grounding of ['model','icon','coordinates'])assert.equal(selectContext(feed,owner,{...data,grounding}).kind,'pair')
  assert.equal(selectContext(feed,owner,{...data,action:{...click,target:'密码'}}),undefined)
  assert.equal(selectContext(feed,owner,{...data,before:{...before,foreground:3}}),undefined)
  assert.equal(selectContext(feed,owner,{...data,action:{...click,target:'未指定形状'}}).kind,'sequence')
})
test('wait and zoom keep the event and explicit before-after evidence in scope',()=>{
  const timeline=new VisualTimeline(),feed=new VisionFeed(null,{timeline}),owner={}
  feed.owner=owner;timeline.scope=feed.memory.generation=1
  const before=frame(573),waiting=frame(598),zoom=frame(606),latest=frame(614)
  feed.memory.scope={...before,...before.bounds}
  feed.memory.samples=[{frameId:560,at:50400,packet:Buffer.from('old'),bytes:3}]
  timeline.bookmark={reference:573,ids:[560],id:560}
  assert.equal(feed.recall(owner,'event560',zoom,latest),undefined)
  const pair={ref:{...before,revision:0},at:frame(556).time,step:1,image:'pair',previousId:556}
  const turn=Object.create(QwenTurn.prototype)
  for(const [k,v] of Object.entries({historyEnabled:true,frame:before,task:{work:{revision:0}},clickPair:pair,turnCount:2,
    hooks:{advanceLook:(a,b)=>timeline.advanceLook(feed.memory,a,b)},log(){},alignPast(){}}))
    Object.defineProperty(turn,k,{value:v,writable:true})
  assert.equal(turn.attachContext({},before,waiting,{name:'wait'}).image,'pair')
  assert.equal(turn.attachContext({},before,waiting,{name:'wait'}),undefined)
  assert.equal(turn.recentPair({...waiting,foreground:47}),undefined)
  turn.hooks.advanceLook(before,waiting)
  timeline.advanceLook(feed.memory,waiting,zoom)
  assert.equal(feed.recall(owner,'event560',zoom,latest).frameId,560)
  assert.equal(feed.recall(owner,'event560',zoom,frame(860)),undefined)
  assert.equal(feed.recall(owner,'event560',zoom,{...latest,foreground:1}),undefined)
})
test('contact summary reports measurements without inferring UI events',()=>{
  const prior={id:1,screen:'unchanged',local:'unchanged'}
  assert.equal(contactObservation([prior]),undefined)
  assert.equal(contactObservation([prior,{...prior,id:2}]),undefined)
  assert.match(contactObservation([prior,{...prior,id:2,nearby:[1]}]),/2 次/)
  assert.equal(contactObservation([{...prior,screen:'changed'}]),'最近一次点击前后，全屏有变化，落点附近未测到明显变化。')
  assert.match(contactObservation([prior,{...prior,id:2,nearby:[1],screen:'changed'}]),/2 次.*全屏有变化/)
  assert.equal(contactObservation([{...prior,local:'unknown',screen:'changed'}]),undefined)
})
