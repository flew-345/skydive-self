import test from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as sleep} from 'node:timers/promises'
import {VisionFeed} from '../src/main/vision-feed.mjs'
import {FeedbackWindow} from '../src/main/feedback-window.mjs'

const click={name:'click',x:500,y:500}
const pixels=Buffer.alloc(160*90*4)
for(let i=0;i<pixels.length;i+=4) pixels.fill((i%28)*9,i,i+3)
const oldFrame={sample:pixels,bounds:{x:0,y:0,width:160,height:90},id:1,foreground:10,time:0}
function view(kind){
 const sample=Buffer.from(pixels)
 if(kind==='blank')sample.fill(255)
 if(kind==='loading')sample.fill(80,0,23000)
 if(kind==='hover')sample.fill(255,4*80*89,4*80*89+40)
 if(kind==='ready')sample.fill(25,0,31000)
 return {...oldFrame,time:Date.now(),sample,kind}
}
async function run(Type,pattern,action=click,budget){
 const start=performance.now()
 const feed=new Type(async()=>{
   const t=performance.now()-start
   await sleep(22)
   return view(pattern(t))
 })
 feed.start({},null,{record:false})
 try{
   const f=await feed.feedback(oldFrame,action,budget)
   return {frame:f.kind,ms:Math.round(performance.now()-start),status:f.feedbackWindow?.status,reads:f.feedbackReads}
 }finally{feed.stop()}
}
test('capture loop waits for delayed changes in simulated pixels',async()=>{
 const cases={
   hover:t=>t<480?'hover':'ready',
   blank:t=>t<800?'blank':'ready',
   immediate:t=>'ready',
   delayed:t=>t<420?'old':'ready',
   staged:t=>t<140?'hover':t<320?'loading':'ready',
   static:t=>'old',
   continuous:t=>Math.floor(t/40)%2?'loading':'ready'
 }
 await Promise.all(Object.entries(cases).map(async([name,pattern])=>{
   const next=await run(VisionFeed,pattern)
   if(!['static','continuous'].includes(name))assert.equal(next.frame,'ready',name)
   if(name==='static')assert.equal(next.status,'little_change')
   assert.ok(next.ms<1750)
 }))
})
test('wait, typing and explicit recovery keep fast read',async()=>{
 for(const [action,budget] of [[{name:'wait'}],[{name:'type'}],[click,0]]){
    const res=await run(VisionFeed,()=> 'ready',action,budget)
    assert.equal(res.reads,1)
    assert.equal(res.status,undefined)
 }
})
test('retiring owner cancels observation',async()=>{
 const feed=new VisionFeed(async()=>view('old'))
 feed.start({},null,{record:false})
 const result=feed.feedback(oldFrame,click)
 await sleep(10);feed.stop()
 await assert.rejects(result,/No frame/)
})
test('animation never forces indefinite wait, sparse page is not called stable',()=>{
 for(const kind of ['blank','animation']){
   const window=new FeedbackWindow(oldFrame,click)
   for(let t=0;t<=1200;t+=80){
     const f=view(kind==='blank'?kind:(t%160?'ready':'loading'))
     const status=window.inspect(f,t)
     if(t<1150) assert.equal(status,undefined)
     else assert.equal(status,kind==='blank'?'sparse':'moving')
   }
 }
})
test('late page change after small initial hover',()=>{
 const w=new FeedbackWindow(oldFrame,click)
 let result
 for(let t=40;t<1600;t+=100){
   const f=view(t<900?'hover':'ready')
   if(w.inspect(f,t)){result=f.kind;break}
 }
 assert.equal(result,'ready')
})
