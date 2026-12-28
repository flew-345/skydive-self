import test from 'node:test'
import assert from 'node:assert/strict'
import {ObservationHistory} from '../src/vision/observation-history.mjs'
import {VisualMemory} from '../src/main/visual-memory.mjs'
import {sessionFor} from '../src/provider-broker/realtime-tools.mjs'
import {desktopRequest} from '../src/provider-broker/deepseek-request.mjs'
import {TaskSession} from '../src/agent/task-state.mjs'

const frame=(time,image='full-secret')=>({id:1,foreground:82394926,frameId:time+1,visualGeneration:3,
  scaleFactor:1,bounds:{width:1200,height:760,x:0,y:0},image,time})
const rect=[10,20,400,500]
function zoom(log,n,crop,screen,area=rect){
  const f=frame(100*n,screen)
  log.prepare(f,1,null,{x:150,y:160},{past:{image:crop,rect:area},result:{ok:true}})
  return log.project(f,1,[crop,screen],n)
}
test('different views, reversals and unrelated full-screen changes are measured independently',()=>{
  const log=new ObservationHistory()
  zoom(log,1,'crop-secret','full-1')
  const same=zoom(log,2,'crop-secret','full-2').recent[0]
  assert.equal(same.sameCrop,true)
  assert.equal(same.sameScreen,false)
  zoom(log,3,'crop-2','full-3')
  zoom(log,4,'crop-secret','full-1')
  const summary=zoom(log,5,'crop-secret','full-1',[0,10,390,490])
  assert.equal(summary.regions,2)
  assert.equal(summary.recent[0].count,4)
  assert.equal(summary.recent[0].screenChanges,3)
  assert.equal(summary.recent[0].cropChanges,2)
  assert.equal(summary.recent[1].comparedTo,undefined)
  assert.doesNotMatch(JSON.stringify(summary),/secret|full-|82394926|photo|fingerprint/)
  assert.equal(JSON.stringify(log),'{}')
  for(let i=6;i<=60;i++)zoom(log,i,'detail','screen',[i,0,i+320,300])
  const end=log.project(frame(6100),1,[],61)
  assert.equal(end.reads,16)
  assert.equal(end.recent.length,4)
})
test('only supplied historical images are marked attached, never a failed or displaced read',()=>{
  const log=new ObservationHistory()
  const f=frame(4000)
  const past={frameId:1900,image:'archive'}
  const result={ok:true,ageMs:2100,offsetMs:30}
  log.prepare(f,1,'event1900',null,{past,result})
  const first=log.project(f,1,['archive','extra',f.image],1).recent[0]
  assert.equal(first.status,'attached')
  assert.equal(first.readFrame,1900)
  assert.equal(first.offsetMs,30)
  assert.equal(first.readAgeMs,2100)
  log.prepare(f,1,'speech',null,{past,result})
  assert.equal(log.project(f,1,['different',f.image],2).recent.at(-1).status,'not_attached')
  log.prepare(f,1,'arbitrary-secret',null,{past:{image:'substitute'},result:{ok:false}})
  const miss=log.project(f,1,['substitute',f.image],3).recent.at(-1)
  assert.equal(miss.status,'unavailable')
  assert.equal(miss.kind,'unknown')
  assert.equal(miss.readFrame,undefined)
  assert.equal(log.project(f,1,[],4).reads,3)
  log.prepare(f,1,'reference',null,{past:{...past,image:f.image},result})
  const shared=log.project(f,1,[f.image],5).recent.at(-1)
  assert.equal(shared.sameAsScreen,true)
  assert.equal(shared.status,'attached')
})
test('no cross-surface, revision, stale prepared read or lifetime carry',()=>{
  for(const change of [{foreground:4},{id:42},{visualGeneration:2},{scaleFactor:2},{time:50},{bounds:{width:42}}]){
    const log=new ObservationHistory()
    zoom(log,1,'a','b')
    assert.equal(log.project({...frame(200),...change},1,[],2),undefined)
    assert.equal(log.project(frame(300),1,[],3),undefined)
  }
  const log=new ObservationHistory()
  zoom(log,1,'a','b')
  assert.equal(log.project(frame(300),2,[],2),undefined)
  log.prepare(frame(300),2,null,null,{past:{image:'zoom',rect},result:{ok:true}})
  assert.equal(log.project(frame(400),2,['zoom',frame(400).image],3),undefined)
  zoom(log,5,'a','b')
  log.clear()
  assert.equal(log.project(frame(600),1,[],6),undefined)
})
test('15 second relative read includes inference slack and remains independent from exact event and speech read',()=>{
  const img={isEmpty:()=>false,getSize:()=>({width:480,height:320}),resize:()=>img,toJPEG:()=>Buffer.from('image')}
  const m=new VisualMemory({packed:true})
  m.start(0)
  const at=t=>({...frame(t),preview:img})
  for(let t=0;t<=36000;t+=100)m.remember(at(t))
  assert.equal(m.stats().historySpan,21000)
  assert.equal(m.recall('15',at(30000),at(36000)).frameId,15001)
  assert.equal(m.recall(15.001,at(30000),at(36000)),undefined)
  assert.equal(m.recall(15,at(30000),at(36001)).offsetMs,100)
  assert.equal(m.recall('event',at(30000),at(36001),15001),undefined)
  assert.equal(m.recall('speech',at(30000),at(36001)).frameId,1)
  assert.equal(m.recall('speech',at(30000),at(60001)).frameId,1)
  assert.equal(m.recall('event',at(30000),at(60001),1),undefined)
  assert.match(sessionFor(false,true).tools.find(t=>t.function.name==='look').function.parameters.properties.lookback.description,/最多15/)
})
test('no input claim after a read, independent review sees delivered point without previous claims',()=>{
  const job=new TaskSession()
  const packet=desktopRequest(sessionFor(false,true),{state:job.context(),context:[],mode:'current',
    spokenInOrder:['操作'],recent:[{name:'look'},{receipt:'{"ok":true}'}],images:['A']})
  assert.doesNotMatch(packet.messages[0].content,/已经执行过操作/)
  job.contextMemory.receipt({requestId:1,before:frame(500),issuedAt:500},{name:'click',x:501,y:91},
    {frameId:2,beforeId:3,afterId:4,afterInput:'changed'},'unchanged',0,frame(800))
  job.task.work.claim('unverified success')
  const review=job.contextMemory.project(job,'review')
  assert.deepEqual(review.receipts[0].point,[501,91])
  assert.doesNotMatch(JSON.stringify(review),/unverified|82394926|secret/)
})
