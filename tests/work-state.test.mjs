import test from 'node:test'
import assert from 'node:assert/strict'
import {linkSample,WorkState,sampleDelay,staleTarget} from '../src/agent/work-state.mjs'
test('phase reports cannot skip steps or count one observation twice',()=>{
 const work=new WorkState()
 work.install(['找到收藏','播放选定视频','调整时间'])
 work.observe('进入收藏','changed')
 assert.equal(work.report(2,'打开的视频标题匹配'),false)
 assert.equal(work.report(1,'操作成功'),false)
 assert.equal(work.report(1,'个人收藏列表已显示'),true)
 assert.equal(work.report(2,'视频内容已显示'),false)
 work.observe('出现播放器','changed')
 assert.equal(work.report(2,'视频标题和收藏条目匹配'),true)
 assert.equal(work.current,'调整时间')
 assert.equal(work.view().confirmed.length,2)
})
test('adaptive observations distinguish idle, small cursor motion and a replaced target',()=>{
 const a={time:1,id:2,foreground:10,sample:Buffer.alloc(160*90*4)}
 const b={...a,time:2,sample:Buffer.from(a.sample)}
 b.sample[45*640]=255
 assert.equal(staleTarget(a,b,{name:'click',x:500,y:500}),'')
 for(let y=40;y<51;y++)b.sample.fill(255,y*640+290,y*640+350)
 assert.equal(staleTarget(a,b,{name:'click',x:500,y:500}),'target')
 assert.equal(staleTarget(a,b,{name:'click',x:50,y:100}),'')
 assert.ok(sampleDelay(a,b,'reply')<sampleDelay(a,a,'reply'))
 assert.equal(staleTarget(a,{...b,foreground:12},{name:'type'}),'focus')
})
test('stage diagnostics are bounded, preserve evidence rules and reset on new plans',()=>{
 const w=new WorkState()
 w.install(['第一项','第二项'])
 for(const [n,p,reason] of [[2,'画面依据','ahead'],['1','画面依据','invalid_number'],[1,undefined,'missing_proof'],[1,'短','proof_length'],[1,'操作成功','generic_proof']]){
   assert.equal(w.report(n,p),false)
   assert.equal(w.view().stageIssue.reason,reason)
   assert.equal(w.stageIssue.count,1)
   assert.equal(w.index,0)
 }
 assert.equal(w.report(1,'目录已经可见'),true)
 assert.equal(w.stageIssue,null)
 assert.equal(w.report(1,'目录已经可见'),false)
 assert.equal(w.stageIssue.reason,'behind')
 assert.equal(w.report(2,'详情页面可见'),false)
 assert.equal(w.stageIssue.reason,'same_observation')
 w.install(['核对最终状态'])
 assert.equal(w.stageIssue,null)
})

test('sustained background motion preserves a stationary visible target only',()=>{
  const frame=(time,shade)=>{
    const sample=Buffer.alloc(160*90*4,shade)
    sample.fill(0,640*40,640*51)
    sample.fill(255,640*45,640*46)
    return {time,id:1,foreground:1,sample}
  }
  const a=frame(1,0),b=frame(2,100),c=frame(3,200)
  const click={name:'click',x:500,y:500}
  assert.equal(staleTarget(a,c,click),'scene')
  linkSample(b,c)
  assert.equal(staleTarget(a,c,click),'')
  assert.equal(staleTarget(a,c,{...click,y:475}),'scene')
  assert.equal(staleTarget(a,c,{name:'type'}),'scene')
  c.sample.fill(0,640*45,640*46)
  assert.equal(staleTarget(a,c,click),'scene')
})

test('a one-off scene switch with a static toolbar still triggers observation',()=>{
  const a={time:1,sample:Buffer.alloc(160*90*4)}
  a.sample.fill(255,640*45,640*46)
  const b={time:2,sample:Buffer.from(a.sample)}
  b.sample.fill(255,0,640*40)
  const c={...b,time:3}
  linkSample(b,c)
  assert.equal(staleTarget(a,c,{name:'click',x:500,y:500}),'scene')
})
