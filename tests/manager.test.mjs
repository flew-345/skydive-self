import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {setImmediate as tick} from 'node:timers/promises'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {TaskManager,eventLog,intent} from '../src/agent/task-manager.mjs'
import {QwenTurn} from '../src/provider-broker/qwen.mjs'
import {SpeechGate} from '../src/agent/speech-gate.mjs'
class Socket extends EventEmitter {
  sent=[]
  send(s) {
    const e=JSON.parse(s)
    this.sent.push(e)
    if(e.type==='session.update')setImmediate(()=>this.emit('message',JSON.stringify({type:'session.updated'})))
  }
  terminate(){}
}
const criteria=[{goal:'范围和对象',check:'列表与标题一致'},{goal:'最终状态',check:'当前读数满足要求'}]
const launch={type:'function_call',name:'open_apps',call_id:'a',arguments:'{"targets":["默认浏览器"]}'}
const type={type:'function_call',name:'desktop_action',call_id:'b',arguments:'{"action":"type","text":"private-value"}'}
function setup(t,manager=new TaskManager()) {
  const state={hwnd:2,actions:[],messages:[],events:[],launches:0}
  const capture=async()=>({foreground:state.hwnd,id:1,bounds:{width:1000,height:1000},image:'frame'+state.actions.length})
  const turn=new QwenTurn('fake',{
    capture,launch:async()=>{state.launches++;return {ok:true,handle:2}},
    act:async a=>state.actions.push(a),caption(){},complete:m=>state.messages.push(m),
    stop:m=>state.messages.push(m),log:(event,fields)=>state.events.push({event,...fields})
  },Socket,{manager})
  t.after(()=>turn.end())
  const event=(type,data={})=>turn.receive(JSON.stringify({type,...data}))
  async function connect() {
    await event('session.created')
    for(let i=0;i<20 && ['configuring','checking'].includes(turn.phase);i++)await tick()
  }
  async function speak(transcript) {
    await connect()
    turn.image(await capture())
    turn.audio(Buffer.alloc(3200))
    await event('input_audio_buffer.committed')
    await event('conversation.item.input_audio_transcription.completed',{transcript})
  }
  const reply=(...output)=>event('response.done',{response:{status:'completed',output}})
  return {state,manager,event,connect,speak,reply,turn}
}

test('control phrases are anchored and do not reinterpret typed content',()=>{
  for(const s of ['你还记得你在干什么吗？','刚刚你在做什么','我刚才让你干什么了','进度如何']) assert.equal(intent(s),'status')
  for(const s of ['等一下','先停一下','暂停任务']) assert.equal(intent(s),'pause')
  for(const s of ['继续刚才的任务','继续','恢复之前的任务']) assert.equal(intent(s),'resume')
  for(const s of ['输入继续','打开之前的文件','搜索暂停','继续播放音乐','不要继续刚才的任务']) assert.notEqual(intent(s),'resume')
})
test('busy speech gate catches short stop words and rejects one-block noise',()=>{
  let begins=0,packets=0
  const g=new SpeechGate({busy:()=>true,begin:()=>begins++,audio:()=>packets++,finish(){}})
  for(const x of [.1,0,0,0])g.push('pcm',x)
  assert.equal(begins,0)
  for(let i=0;i<2;i++)g.push('pcm',.08)
  assert.equal(begins,1)
  assert.equal(packets,6)
})
test('interruption -> status -> pause -> resume across independent connections',async t=>{
  const a=setup(t)
  await a.speak('打开B站网页版然后搜索音乐并播放第一个视频')
  await a.reply(launch)
  a.turn.end()
  assert.equal(a.manager.current.status,'paused')
  for(const request of ['你还记得你在干什么吗','等一下']){
    const b=setup(t,a.manager)
    await b.speak(request)
    await b.reply(type)
    assert.equal(b.state.actions.length,0)
    assert.equal(b.turn.phase,'closed')
    if(request.includes('记得')) assert.match(b.state.messages[0],/B站.*搜索音乐.*播放.*默认浏览器.*待核对/)
  }
  const c=setup(t,a.manager)
  await c.speak('继续刚才的任务')
  await c.reply(launch)
  assert.equal(c.turn.phase,'connecting')
  await c.connect()
  assert.equal(c.turn.phase,'committing')
  assert.equal(c.turn.steps,1)
  assert.equal(c.state.launches,0)
  assert.match(JSON.stringify(c.turn.socket.sent),/B站/)
  await c.event('input_audio_buffer.committed')
  await c.reply(type)
  assert.equal(c.state.actions.length,1)
  assert.equal(c.turn.steps,2)
})
test('one transport recovery, stale socket excluded, repeated input refused',async t=>{
  const a=setup(t)
  await a.speak('输入文字再保存')
  await a.reply(type)
  const old=a.turn.socket
  old.emit('error',Error('offline'))
  assert.notEqual(a.turn.socket,old)
  old.emit('close',1006)
  await a.connect()
  assert.equal(a.turn.phase,'committing')
  assert.doesNotMatch(JSON.stringify(a.turn.socket.sent),/private-value/)
  await a.event('input_audio_buffer.committed')
  await a.reply(type)
  assert.equal(a.state.actions.length,1)
  a.turn.socket.emit('close',1006)
  assert.equal(a.turn.phase,'closed')
  assert.equal(a.manager.current.status,'paused')
  assert.equal(a.state.events.filter(e=>e.event==='reconnect').length,1)
})
test('resume checks window, no input on changed focus',async t=>{
  const a=setup(t)
  await a.speak('打开浏览器然后搜索新闻')
  await a.reply(launch)
  a.turn.end()
  const b=setup(t,a.manager)
  b.turn.restore(a.manager.current)
  b.state.hwnd=3
  await b.connect()
  assert.equal(b.turn.phase,'closed')
  assert.equal(b.state.actions.length,0)
  assert.match(b.state.messages[0],/窗口已变化/)
})
test('interrupted in-flight input cannot be replayed',async t=>{
  const a=setup(t)
  let release
  a.turn.hooks.act=()=>new Promise(resolve=>{release=resolve})
  await a.speak('输入文字再保存')
  const result=a.reply(type)
  a.turn.end()
  release()
  await result
  assert.match(a.manager.resumeBlock(),/部分/)
})
test('cancel, expiry and short follow-up keep separate lifetimes',async t=>{
  let time=1
  const manager=new TaskManager(()=>time)
  const a=setup(t,manager)
  await a.speak('打开浏览器')
  await a.reply(launch)
  a.turn.end()
  const b=setup(t,manager)
  await b.speak('取消任务')
  await b.reply(type)
  assert.equal(manager.current,null)
  const c=setup(t,manager)
  await c.speak('打开浏览器')
  await c.reply(launch)
  time+=600001
  assert.equal(manager.current,null)
})
test('event log is ordered, bounded and excludes sensitive fields',t=>{
  const dir=mkdtempSync(join(tmpdir(),'sky-events-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'task-events.jsonl')
  const log=eventLog(dir)
  log('startup')
  log('dispatch',{action:'type',step:1,goal:'private-value',key:'sk-dummy',image:'raw-pixels',text:'content',reason:'sk-secret'})
  const raw=readFileSync(file,'utf8')
  assert.doesNotMatch(raw,/private-value|sk-|raw-pixels|content/)
  assert.deepEqual(raw.trim().split('\n').map(l=>JSON.parse(l).seq),[1,2])
  writeFileSync(file,' '.repeat(1048577))
  log('quit')
  assert.equal(JSON.parse(readFileSync(file,'utf8')).event,'quit')
  assert.equal(readFileSync(file+'.1','utf8').length,1048577)
})
test('new speech after a normal finish remembers progress without reissuing tools',async t=>{
  const a=setup(t)
  await a.speak('打开浏览器')
  await a.reply(launch)
  await a.event('input_audio_buffer.committed')
  await a.reply({type:'message',content:[{text:'浏览器已打开'}]})
  assert.equal(a.turn.phase,'ready')
  assert.match(a.manager.resumeBlock(),/已结束/)
  a.turn.resume()
  a.turn.audio(Buffer.alloc(3200))
  await a.event('input_audio_buffer.committed')
  await a.event('conversation.item.input_audio_transcription.completed',{transcript:'你还记得刚才在做什么吗'})
  await a.reply(launch)
  assert.equal(a.state.launches,1)
  assert.match(a.state.messages.at(-1),/打开浏览器/)
})
test('duplicate request to launch receives correction instead of another launch or silent exit',async t=>{
  const a=setup(t)
  await a.speak('打开浏览器然后搜索音乐')
  await a.reply(launch)
  await a.event('input_audio_buffer.committed')
  await a.reply({...launch,call_id:'repeat'})
  assert.equal(a.state.launches,1)
  assert.equal(a.turn.phase,'reply')
  assert.ok(a.state.events.some(e=>e.event==='duplicate_launch'))
})
test('late control transcript takes priority over proposed input',async t=>{
  const a=setup(t)
  await a.connect()
  a.turn.audio(Buffer.alloc(3200))
  await a.event('input_audio_buffer.committed')
  const response=a.reply(type)
  await a.event('conversation.item.input_audio_transcription.completed',{transcript:'等一下'})
  await response
  assert.equal(a.state.actions.length,0)
  assert.equal(a.turn.phase,'closed')
})
test('renderer control buttons use the restricted preload channels',async()=>{
  const {runInNewContext}=await import('node:vm')
  const file=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8')
  const nodes=Object.fromEntries([...file('ui/index.html').matchAll(/id="([\w-]+)"/g)].map(m=>[m[1],{dataset:{},setAttribute(){}}]))
  const sent=[],handlers={}
  const scope={process:{argv:[]},document:{getElementById:id=>nodes[id],querySelectorAll:()=>[]}}
  scope.require=()=>({contextBridge:{exposeInMainWorld:(k,v)=>scope[k]=v},ipcRenderer:{on:(k,v)=>handlers[k]=v,send:(...a)=>sent.push(a)}})
  runInNewContext(file('preload/index.cjs'),scope)
  runInNewContext(file('ui/app.mjs').replace(/^import .*\r?\n/,''),scope)
  handlers.panel({}, {open:false,saved:true,recording:true,model:'qwen3.8-omni-flash-realtime',workspace:'ws-demo'})
  assert.equal(nodes.workspace.required,true)
  assert.equal(nodes.token.required,false)
  assert.equal(nodes.token.value,'')
  assert.equal(nodes.recordDialogue.checked,true)
  nodes.model.value='qwen3.5-omni-plus-realtime'
  nodes.model.onchange()
  assert.equal(nodes.workspace.required,false)
  assert.equal(nodes.workspace.value,'ws-demo')
  handlers['task-state']({},{running:true,saved:true})
  nodes.progress.onclick()
  nodes.toggle.onclick()
  handlers['task-state']({},{running:false,saved:true})
  nodes.toggle.onclick()
  nodes.logs.onclick()
  assert.deepEqual(sent,[['task-control','status'],['task-control','pause'],['task-control','resume'],['logs']])
})



import {SpeechCheck} from '../src/provider-broker/speech-check.mjs'
import {classifySpeech} from '../src/agent/speech-intent.mjs'
function probe(t,a,opts={}){
  const events=[]
  const p=new SpeechCheck({Socket,endpoint:'unused',key:'unused',goal:a.turn.goal,
    context:a.turn.speechContext?.()||a.turn.goal,
    troubled:a.turn.speechTroubled?.()===true,
    log:(event,data)=>events.push({event,...data}),...opts})
  t.after(()=>p.close())
  assert.ok(a.turn.checkSpeech(p))
  const emit=(type,extra={})=>p.ws.emit('message',JSON.stringify({type,...extra}))
  emit('session.created')
  p.audio(Buffer.alloc(3200,1))
  p.finish()
  emit('session.updated')
  return {p,events,emit,transcribe:transcript=>emit('conversation.item.input_audio_transcription.completed',{transcript})}
}
test('explicit correction pauses, retaining the confirmed launch and blocking queued input',async t=>{
  const a=setup(t)
  await a.speak('打开浏览器然后搜索音乐')
  const socket=a.turn.socket
  let release
  a.turn.hooks.launch=()=>new Promise(resolve=>release=resolve)
  const launching=a.reply(launch)
  await new Promise(r=>setTimeout(r,441))
  assert.equal(a.turn.inFlight,true)
  const {p,events,transcribe}=probe(t,a)
  release({ok:true,handle:2})
  await launching
  assert.equal(a.manager.current.uncertain,false)
  assert.equal(a.manager.current.task.launches.length,1)
  await a.event('input_audio_buffer.committed')
  const next=a.reply(type)
  await tick()
  assert.equal(a.state.actions.length,0)
  assert.deepEqual(p.ws.sent.map(x=>x.type),['session.update','input_audio_buffer.append','input_audio_buffer.commit'])
  assert.doesNotMatch(JSON.stringify(p.ws.sent),/浏览器|tools|image|private-value/)
  transcribe('不是这个')
  await next
  assert.equal(a.state.actions.length,0)
  assert.equal(a.manager.current.status,'paused')
  assert.equal(a.turn.steps,1)
  assert.equal(events.at(-1).intent,'pause')
})
test('timeout and service errors do not cancel a task',async t=>{
  for(const error of [false,true]){
    const a=setup(t)
    await a.speak('输入文字')
    const {p,emit}=probe(t,a,{afterSpeech:10})
    const next=a.reply(type)
    if(error)emit('error',{code:'quota'})
    await next
    assert.equal(a.state.actions.length,0)
    assert.equal(a.turn.phase,'closed')
    assert.ok(p.done)
  }
})
test('pause during launch saves a confirmed window then suppresses remaining launches',async t=>{
  const a=setup(t)
  await a.speak('打开浏览器然后打开记事本')
  let release,n=0
  a.turn.hooks.launch=()=>{n++;return new Promise(r=>release=r)}
  const launching=a.reply({...launch,arguments:'{"targets":["默认浏览器","记事本"]}'})
  const {transcribe}=probe(t,a)
  transcribe('小助手，暂停任务')
  await tick()
  assert.equal(a.turn.phase,'acting')
  release({ok:true,handle:2})
  await launching
  assert.equal(n,1)
  assert.equal(a.turn.phase,'closed')
  assert.equal(a.manager.current.uncertain,false)
  assert.equal(a.manager.resumeBlock(),'')
  assert.equal(a.manager.current.task.launches.length,1)
})
test('Esc wins against late transcription, tool results and pending actions',async t=>{
  const a=setup(t)
  await a.speak('打开浏览器然后搜索音乐')
  const {transcribe,p,emit}=probe(t,a)
  const next=a.reply(type)
  emit('response.done',{response:{output:[type]}})
  a.turn.end()
  transcribe('继续')
  await next
  assert.equal(a.state.actions.length,0)
  assert.ok(p.done)
  assert.equal(a.turn.phase,'closed')
})
test('ambiguous speech keeps the original goal; new tasks require confirmation',async t=>{
  const goal='打开浏览器搜索音乐'
  for(const s of ['妈我马上就来','这个人是谁','你们等一下','小王帮我打开微信','不要取消任务','你晚上吃什么','哈哈哈'])
    assert.equal(classifySpeech(s,goal).decision,'ignore',s)
  for(const s of ['等一下','别搜了','你先停一下','停停停','不对改成搜索周杰伦','你先别动','你搜错了','换一个吧','这个不对','别点了','我让你在收藏里找'])
    assert.equal(classifySpeech(s,goal).decision,'pause',s)
  assert.equal(classifySpeech('小助手切换任务',goal).decision,'confirm')
  const a=setup(t)
  await a.speak(goal)
  const {transcribe}=probe(t,a)
  transcribe('小助手，切换任务')
  await tick()
  assert.equal(a.manager.current.goal,goal)
  assert.equal(a.turn.phase,'closed')
  assert.equal(a.state.actions.length,0)
})
test('progress query answers locally without losing the current goal or emitting text in logs',async t=>{
  const a=setup(t)
  await a.speak('打开浏览器然后搜索音乐')
  const notes=[]
  a.turn.hooks.notice=s=>notes.push(s)
  const {transcribe,events}=probe(t,a)
  transcribe('你还记得你在干什么吗')
  await tick()
  assert.match(notes[0],/搜索音乐/)
  assert.equal(a.turn.phase,'reply')
  assert.doesNotMatch(JSON.stringify(events),/搜索音乐|你还记得/)
})
test('a second stop phrase wins while the first phrase is awaiting ASR',async t=>{
  const a=setup(t)
  await a.speak('打开网页然后搜索音乐')
  const noise=probe(t,a)
  const next=a.reply(type)
  const stop=probe(t,a)
  stop.transcribe('助手别再继续')
  await next
  assert.equal(a.turn.phase,'closed')
  assert.equal(noise.p.done,true)
  assert.equal(a.state.actions.length,0)
})
test('negated changes and reported conversation do not take control',()=>{
  for(const s of ['不要换成其他音乐','别取消任务','叫他停止操作','她问你任务做完了吗'])
    assert.equal(classifySpeech(s,'打开网页搜索音乐').decision,'ignore')
})
test('repeated UIA conflict requests one fresh observation and records only category codes',async t=>{
  const a=setup(t)
  await a.speak('帮我找一个在线画图网站画熊猫')
  await a.reply(launch)
  await a.event('input_audio_buffer.committed')
  const click={...type,arguments:JSON.stringify({action:'click',x:200,y:280,target:'private-label'})}
  a.turn.hooks.ground=async()=>({blocked:true,reason:'附近控件与目标文字不符。'})
  for(let i=1;i<=4;i++){
    await a.reply({...click,call_id:'click'+i})
    if(i===2){
      assert.equal(a.turn.phase,'committing')
      await a.event('input_audio_buffer.committed')
    }
  }
  assert.equal(a.state.actions.length,0)
  assert.equal(a.state.events.filter(e=>e.event==='correction_refresh').length,1)
  assert.equal(a.state.events.find(e=>e.event==='correction_limit').reason,'label_mismatch')
  assert.doesNotMatch(JSON.stringify(a.state.events),/private-label/)
  assert.equal(a.turn.phase,'closed')
})
test('do not correct into a different window',async t=>{
  const a=setup(t)
  await a.speak('打开网页然后搜索')
  await a.reply(launch)
  await a.event('input_audio_buffer.committed')
  a.turn.hooks.ground=async()=>({blocked:true,reason:'滑块不可用。'})
  const click={...type,arguments:JSON.stringify({action:'click',x:250,y:260})}
  await a.reply(click)
  a.state.hwnd=7
  await a.reply({...click,call_id:'second'})
  assert.equal(a.turn.phase,'closed')
  assert.match(a.state.messages.at(-1),/窗口已变化/)
  assert.equal(a.state.actions.length,0)
})

test('drawing workflow uses visible gestures, verified browser shortcut and local stroke evidence',async t=>{
  const a=setup(t)
  let n=0
  a.turn.hooks.capture=async()=>{
    const sample=Buffer.alloc(160*90*4)
    // Simulate the toolbar changing after focus, text entry and navigation.
    sample.fill(Math.min(5,a.state.actions.length)*30,0,640)
    if(a.state.actions.some(x=>x.name==='draw_path'))sample.fill(255,45*160*4,46*160*4)
    return {foreground:2,id:1,bounds:{width:1000,height:1000},sample,image:'frame'+(++n)}
  }
  await a.speak('帮我随便找一个在线画图网站画一个熊猫')
  await a.reply({...launch,arguments:JSON.stringify({targets:['默认浏览器'],plan:['打开应用','定位输入框','输入','搜索','选择结果','准备画布','绘制','检查结果']})})
  let id=0
  const step=async args=>{
    if(a.turn.phase==='connecting')await a.connect()
    if(a.turn.phase==='committing')await a.event('input_audio_buffer.committed')
    await a.reply({...type,call_id:'step'+(++id),arguments:JSON.stringify(args)})
  }
  const focus={action:'key',key:'CTRL+L'}
  await step(focus)
  assert.equal(a.state.actions.length,0)
  a.turn.hooks.isBrowser=()=>true
  await step(focus)
  await step({action:'type',text:'在线画图'})
  await step({action:'key',key:'ENTER'})
  await step({action:'click',x:300,y:420})
  await step({action:'click',x:340,y:300})
  assert.equal(a.turn.task.strokeStats.ink,0)
  await step({action:'draw_path',points:[[300,500],[600,500]],smooth:false})
  assert.equal(a.turn.task.strokeStats.ink,1)
  const done={action:'done',text:'已核对画面',evidence:'画布中央可见模拟笔迹'}
  await step(done)
  await step(done)
  assert.equal(a.turn.phase,'ready')
  assert.equal(a.state.launches,1)
  assert.deepEqual(a.state.actions.map(a=>a.name),['key','type','key','click','click','draw_path'])
})
test('tool may not draw from a plan alone; distinct progressing clicks do not force a fixed route',async t=>{
  const a=setup(t)
  await a.speak('打开网页搜索音乐')
  const send=async (name,action)=>{
    if(a.turn.phase==='committing')await a.event('input_audio_buffer.committed')
    await a.reply({...type,call_id:name,arguments:JSON.stringify(action)})
  }
  await send('unexpected',{action:'draw_path',points:[[100,100],[200,200]],plan:['绘制']})
  assert.equal(a.state.actions.length,0)
  for(let i=0;i<5;i++)await send('click'+i,{action:'click',x:300+i*10,y:500})
  assert.equal(a.state.actions.length,5)
  assert.ok(!a.state.events.some(x=>x.reason==='click_loop'))

})


function operation(id,action){
  return {...type,call_id:String(id),arguments:JSON.stringify(action)}
}
test('four invalid parameter responses recover the original job without repeating input',async t=>{
  const a=setup(t)
  await a.speak('打开B站网页版，找到收藏里的贝多芬病毒并调整到一分钟')
  await a.reply(launch)
  await a.event('input_audio_buffer.committed')
  for(let i=1;i<=4;i++){
    await a.reply(operation(i,{action:'click',x:3000,y:90,target:'private-label'}))
    if(i===2){
      assert.equal(a.turn.phase,'committing')
      await a.event('input_audio_buffer.committed')
    }
  }
  assert.equal(a.turn.phase,'connecting')
  assert.equal(a.state.actions.length,0)
  assert.equal(a.state.events.filter(e=>e.detail==='x_range').length,4)
  assert.doesNotMatch(JSON.stringify(a.state.events),/private-label|贝多芬/)
  await a.connect()
  const context=JSON.stringify(a.turn.socket.sent)
  assert.match(context,/贝多芬/)
  assert.match(context,/x_range/)
  assert.match(context,/restart/)
  await a.event('input_audio_buffer.committed')
  await a.reply(operation(5,{action:'move',x:'140',y:'115'}))
  assert.equal(a.state.launches,1)
  assert.deepEqual(a.state.actions,[{name:'move',x:140,y:115}])
  await a.event('input_audio_buffer.committed')
  for(let i=6;i<=7;i++)await a.reply(operation(i,{action:'click',x:2000,y:10}))
  assert.equal(a.turn.phase,'closed')
  assert.equal(a.manager.current.status,'paused')
  assert.match(a.manager.describe(),/操作参数/)
})
test('uncertain hover re-observes without marking an input as sent',async t=>{
  const a=setup(t)
  await a.speak('点击收藏按钮')
  a.turn.hooks.act=async()=>{throw Error('Uncertain target')}
  a.turn.hooks.locateText=async()=>({x:333,y:123})
  await a.reply(operation(1,{action:'click',x:340,y:125,target:'收藏'}))
  assert.equal(a.turn.phase,'committing')
  assert.equal(a.manager.current.uncertain,false)
  assert.match(JSON.stringify(a.turn.socket.sent),/textCandidate/)
  assert.equal(a.state.actions.length,0)
})
test('unchanged screen blocks nearby duplicate and allows one bounded replan',async t=>{
  const a=setup(t)
  await a.speak('打开收藏')
  a.turn.hooks.capture=async()=>({...a.turn.frame})
  for(const [i,x] of [100,102,200,300,400,500,600].entries()){
    await a.reply(operation(i,{action:'click',x,y:80}))
    if(a.turn.phase==='committing')await a.event('input_audio_buffer.committed')
    if(x===300)assert.equal(a.turn.phase,'reply')
  }
  assert.deepEqual(a.state.actions.map(a=>a.x),[100,200,300,400,500,600])
  assert.equal(a.manager.current.status,'stalled')
  assert.deepEqual(a.state.events.filter(e=>e.event==='recovery').map(e=>e.strategy),['replan','stop'])
})


test('bad coordinates on the very first action can refresh before dispatch',async t=>{
  const a=setup(t)
  await a.speak('点击收藏按钮')
  for(let i=1;i<=2;i++)await a.reply(operation(i,{action:'click',x:20,y:'9%'}))
  assert.equal(a.turn.phase,'committing')
  assert.equal(a.state.actions.length,0)
  assert.equal(a.manager.current.task.failures.at(-1).detail,'y_type')
  await a.event('input_audio_buffer.committed')
  await a.reply(operation(3,{action:'click',x:20,y:90}))
  assert.equal(a.state.actions.length,1)
})
test('potential partial input must not be retried',async t=>{
  const a=setup(t)
  await a.speak('输入一段文字')
  a.turn.hooks.act=async()=>{throw Error('input refused')}
  await a.reply(type)
  assert.equal(a.turn.phase,'closed')
  assert.equal(a.manager.current.uncertain,true)
  assert.equal(a.manager.current.task.failures.at(-1).kind,'execution')
  assert.match(a.manager.resumeBlock(),/核对/)
})


test('favorites constraint blocks public search after browser launch or Ctrl+L',async t=>{
  const a=setup(t)
  await a.speak('打开B站网页版，找到我的收藏里贝多芬病毒的视频，进度条拖到一分钟')
  a.turn.hooks.isBrowser=()=>true
  await a.reply(launch)
  a.turn.task.work.define(criteria,'收藏')
  await a.event('input_audio_buffer.committed')
  await a.reply(operation(2,{action:'type',text:'哔哩哔哩 贝多芬病毒'}))
  assert.equal(a.state.actions.length,0)
  await a.reply(operation(3,{action:'key',key:'CTRL+L'}))
  await a.event('input_audio_buffer.committed')
  await a.reply(operation(4,{action:'type',text:'哔哩哔哩 贝多芬病毒'}))
  assert.equal(a.state.actions.length,1)
  await a.reply(operation(5,{action:'type',text:'https://www.bilibili.com/'}))
  await a.event('input_audio_buffer.committed')
  await a.reply(operation(6,{action:'key',key:'ENTER'}))
  assert.deepEqual(a.state.actions.map(a=>a.name),['key','type','key'])
  assert.equal(a.state.events.filter(e=>e.reason==='boundary_blocked').length,2)
  await a.event('input_audio_buffer.committed')
  await a.reply(operation(7,{action:'click',target:'收藏',x:100,y:100}))
  await a.event('input_audio_buffer.committed')
  assert.equal(a.turn.task.work.satisfied,false)
  await a.reply(operation(8,{action:'type',text:'贝多芬病毒'}))
  assert.equal(a.state.actions.length,4)
  assert.match(JSON.stringify(a.turn.socket.sent),/我的收藏里贝多芬病毒/)
  await a.reply(operation(9,{action:'type',text:'贝多芬病毒',boundaryProof:'收藏列表上方显示搜索当前文件夹'}))
  assert.equal(a.state.actions.length,5)
})
test('ambiguous interruption suppresses a queued completion',async t=>{
  const a=setup(t)
  await a.speak('打开浏览器')
  await a.reply(launch)
  await a.event('input_audio_buffer.committed')
  const {transcribe}=probe(t,a)
  const done=a.reply(operation(2,{action:'done',text:'已完成'}))
  transcribe('这个不对')
  await done
  assert.equal(a.manager.current.status,'paused')
  assert.equal(a.turn.phase,'closed')
})


import {createPlanner} from '../src/provider-broker/planner.mjs'
test('Bailian planner sees the task and frame, but no direct dispatch or raw response logging',async t=>{
 const a=setup(t)
 const goal='打开B站网页版，在我的收藏里找到贝多芬病毒并点开。然后进度条拖到一分钟左右'
 let count=0
 a.turn.hooks.planner=createPlanner('mock',{request:async(url,opts)=>{
   count++
   assert.equal(url,'https://trial.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions')
   const req=JSON.parse(opts.body)
   assert.equal(req.model,'deepseek-v4.1-flash')
   assert.equal(JSON.parse(req.messages[1].content[0].text).goal,goal)
   assert.match(req.messages[1].content[1].image_url.url,/base64,frame/)
   return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({criteria,verdict:'continue',next:'private-suggestion',steps:['进入收藏'],action:'click'})}}]})}
 }})
 await a.speak(goal)
 await a.reply(launch)
 assert.equal(a.state.launches,1)
 assert.equal(a.turn.phase,'committing')
 assert.match(JSON.stringify(a.turn.socket.sent),/private-suggestion/)
 await a.event('input_audio_buffer.committed')
 await a.reply({...launch,call_id:'second'})
 assert.equal(a.state.launches,1)
 assert.equal(count,1)
 assert.doesNotMatch(JSON.stringify(a.state.events),/private-suggestion|贝多芬/)
})
test('stop while planning invalidates late results',async t=>{
 const a=setup(t)
 let resolve,signal
 a.turn.hooks.planner=(_,s)=>new Promise(r=>{resolve=r;signal=s})
 await a.speak('打开浏览器然后搜索音乐')
 const running=a.reply(launch)
 await tick()
 const {transcribe}=probe(t,a)
 transcribe('停一下')
 await tick()
 assert.ok(signal.aborted)
 resolve({criteria,verdict:'continue',next:'late-suggestion',steps:[]})
 await running
 assert.equal(a.state.launches,1)
 assert.equal(a.turn.phase,'closed')
 assert.doesNotMatch(JSON.stringify(a.turn.socket.sent),/late-suggestion/)
})
test('planner errors fall back once and simple tasks skip extra service',async t=>{
 for(const [goal,want] of [['打开浏览器',0],['打开浏览器然后搜索音乐',1]]){
   const a=setup(t)
   let calls=0
   a.turn.hooks.planner=async()=>{calls++;throw Error('quota')}
   await a.speak(goal)
   await a.reply(launch)
   assert.equal(calls,want)
   assert.equal(a.state.launches,1)
   assert.equal(a.state.events.filter(e=>e.event==='planner_fallback').length,want)
 }
})
test('review cannot approve a task with missing local evidence',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器然后搜索音乐')
 await a.reply(launch)
 await a.event('input_audio_buffer.committed')
 a.turn.hooks.planner=async()=>({verdict:'complete',steps:[],next:'完成'})
 await a.reply(operation(2,{action:'done',text:'完成',evidence:'浏览器已打开'}))
 assert.notEqual(a.manager.current.status,'complete')
})


test('local endpoint streams across sentence pauses and submits a single instruction before detecting interruptions',async t=>{
 const manager=new TaskManager()
 const frame={foreground:2,id:1,image:'frame',bounds:{width:1000,height:1000}}
 let busy=false,begins=0,commits=0
 const turn=new QwenTurn('fake',{capture:async()=>frame,committed(){busy=true;commits++},stop(){}},Socket,{manager,localEndpoint:true})
 t.after(()=>turn.end())
 await turn.receive(JSON.stringify({type:'session.created'}))
 await tick()
 const sent=turn.socket.sent
 assert.equal(sent[0].session.turn_detection,null)
 const gate=new SpeechGate({busy:()=>busy,begin:()=>begins++,audio:b=>turn.audio(b),finish:()=>turn.finish()})
 const feed=(n,rms)=>{for(let i=0;i<n;i++)gate.push(Buffer.alloc(3200),rms)}
 feed(20,.04)
 turn.image(frame)
 feed(12,.001)
 assert.equal(turn.working,false)
 assert.equal(commits,0)
 feed(30,.04)
 feed(14,.001)
 assert.equal(begins,1)
 assert.equal(commits,0)
 feed(1,.001)
 await tick()
 assert.equal(turn.working,true)
 assert.equal(commits,1)
 assert.equal(sent.filter(e=>e.type==='input_audio_buffer.commit').length,1)
 assert.equal(sent.filter(e=>e.type==='input_audio_buffer.append').length,77)
 await turn.receive(JSON.stringify({type:'input_audio_buffer.committed'}))
 assert.equal(sent.filter(e=>e.type==='response.create').length,1)
 feed(2,.05)
 assert.equal(begins,2)
})


test('unified speech resumes after ambient conversation without accepting a new task',async t=>{
 for(const phrase of ['你晚上吃什么','我们打把游戏吧','帮我打开微信','你们等一下','不要停','不要停下来','室友在聊天','停车场在哪','他说停一下','']){
   const a=setup(t)
   await a.speak('打开浏览器然后搜索音乐')
   const {transcribe}=probe(t,a)
   const pending=a.reply(launch)
   transcribe(phrase)
   await pending
   assert.equal(a.state.launches,1,phrase)
   assert.equal(a.manager.current.goal,'打开浏览器然后搜索音乐')
 }
})
test('unified speech keeps voice stops and addressed corrections',async t=>{
 for(const phrase of ['停','停停停','先停一下','别搜了','小助手，等一下','小助手，不对，换成别的','不是这个','你刚才点错了','你找错了','停一下']){
   const a=setup(t)
   await a.speak('打开浏览器然后搜索音乐')
   const {transcribe}=probe(t,a)
   const pending=a.reply(launch)
   transcribe(phrase)
   await pending
   assert.equal(a.state.launches,0,phrase)
   assert.equal(a.turn.phase,'closed',phrase)
 }
})


test('repairs are available at different steps without spending the review call',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器然后搜索音乐')
 const calls=[]
 a.turn.hooks.planner=async({stage})=>{calls.push(stage);return {criteria,verdict:'continue',next:'查看画面',steps:[]}}
 for(const [stage,step] of [['initial',0],['repair',1],['repair',1],['repair',4],['repair',6],['repair',7],['repair',8],['review',8]]){
   a.turn.steps=step
   await a.turn.consult(stage,a.turn.frame)
 }
 assert.deepEqual(calls,['initial','repair','repair','repair','repair','review'])
})
test('tab request checks actual disappearance and never replays an uncertain close',async t=>{
 for(const gone of [true,false]){
  const a=setup(t)
  await a.speak('帮我关掉之前那个错误网页')
  a.turn.hooks.isBrowser=()=>true
  a.turn.hooks.tabPoint=async action=>({action:{...action,x:210,y:20},title:'错误页面',count:2,via:'tab-close'})
  a.turn.hooks.tabGone=async()=>gone
  await a.reply(operation(1,{action:'click',x:999,y:0,target:'关闭'}))
  assert.equal(a.state.actions.length,0)
  await a.reply(operation(2,{action:'click',target:'关闭标签页：错误页面'}))
  assert.equal(a.state.actions.length,1)
  assert.equal(a.state.actions[0].x,210)
  assert.equal(a.turn.phase,gone?'committing':'closed')
  assert.equal(a.manager.current.uncertain,!gone)
 }
})

test('browser immediately observes and sends a late plan before any unplanned input',async t=>{
 const a=setup(t)
 await a.speak('帮我打开B站网页版，然后找到收藏里的视频')
 a.turn.localEndpoint=true
 let resolvePlan
 a.turn.hooks.planner=()=>new Promise(r=>resolvePlan=r)
 const started=a.reply(launch)
 await tick()
 assert.equal(a.state.launches,1)
 assert.equal(a.state.actions.length,0)
 resolvePlan({criteria,verdict:'continue',steps:['进入收藏','打开视频'],next:'查看导航栏'})
 await started
 assert.equal(a.turn.task.work.current,'进入收藏')
 assert.match(a.manager.describe(),/进入收藏/)
 await a.event('input_audio_buffer.committed')
 await a.reply(type)
 assert.equal(a.state.actions.length,0)
 assert.match(JSON.stringify(a.turn.socket.sent),/进入收藏/)
 await a.event('input_audio_buffer.committed')
 a.turn.hooks.planner=async()=>({verdict:'continue',steps:['进入收藏'],next:'先核实范围',checks:
   criteria.map((_,i)=>({id:i+1,state:'missing',evidence:'只显示浏览器'}))})
 await a.reply(operation(2,{action:'done',text:'完成',evidence:'只显示浏览器'}))
 assert.equal(a.turn.task.work.pending.length,2)
 assert.notEqual(a.manager.current.status,'complete')
})
test('explicit supplement aborts obsolete planning and preserves source, progress and new constraint',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器然后找到收藏里的视频')
 let saved,resolvePlan
 a.turn.hooks.revise=m=>{saved=m}
 a.turn.hooks.planner=()=>new Promise(r=>resolvePlan=r)
 const pending=a.reply(launch)
 await tick()
 const {transcribe}=probe(t,a)
 transcribe('小助手，补充一下，是小提琴版')
 await tick()
 resolvePlan({criteria,verdict:'continue',steps:['旧建议'],next:'旧建议'})
 await pending
 assert.equal(a.state.launches,1)
 assert.equal(saved.goal,'打开浏览器然后找到收藏里的视频')
 assert.deepEqual(saved.task.work.changes,['是小提琴版'])
 assert.equal(saved.task.advice,null)
 assert.doesNotMatch(JSON.stringify(a.state.events),/小提琴/)
 const b=setup(t,a.manager)
 b.turn.restore(saved)
 b.turn.hooks.planner=async ctx=>{
   assert.equal(ctx.stage,'revise')
   assert.deepEqual(ctx.work.changes,['是小提琴版'])
   return {criteria,verdict:'continue',steps:['寻找小提琴版'],next:'检查收藏'}
 }
 await b.connect()
 assert.equal(b.turn.task.work.current,'寻找小提琴版')
 assert.match(JSON.stringify(b.turn.socket.sent),/小提琴/)
})
test('a changed desktop discards a queued click before input',async t=>{
 const a=setup(t)
 await a.speak('点击播放')
 a.turn.frame.time=1
 a.turn.frame.sample=Buffer.alloc(160*90*4)
 a.turn.liveFrame={...a.turn.frame,time:2,sample:Buffer.alloc(160*90*4,255),image:'changed'}
 await a.reply(operation(1,{action:'click',x:130,y:270}))
 assert.equal(a.state.actions.length,0)
 assert.equal(a.turn.frame.image,'changed')
 assert.equal(a.turn.phase,'committing')
})


test('a late review of a replaced screen cannot finish the job',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器然后浏览网页')
 a.turn.steps=2
 a.turn.task.work.define(criteria)
 a.turn.task.work.install(['核对网页'])
 a.turn.frame={...a.turn.frame,time:10,sample:Buffer.alloc(160*90*4)}
 a.turn.hooks.capture=async()=>a.turn.frame
 a.turn.hooks.planner=async()=>{
   a.turn.liveFrame={...a.turn.frame,time:12,sample:Buffer.alloc(160*90*4,255),image:'new-scene'}
   return {verdict:'complete',steps:[],next:'完成',checks:allMet}
 }
 await a.turn.finishReply('完成',operation(1,{action:'done'}),'看到了目标网页')
 assert.equal(a.turn.phase,'committing')
 assert.equal(a.turn.frame.image,'new-scene')
 assert.equal(a.turn.task.finalVerifiedAt,undefined)
 assert.ok(!a.state.messages.includes('完成'))
})

const allMet=[{id:1,state:'met',evidence:'列表与标题一致'},{id:2,state:'met',evidence:'显示目标读数'}]
test('satisfied outcomes preempt a redundant action, contradictory review cannot pass',async t=>{
 for(const match of [true,false]){
   const a=setup(t)
   await a.speak('打开B站，在我的收藏里找到贝多芬病毒并点开，然后把进度条拖到一分钟左右')
   await a.reply(launch)
   await a.event('input_audio_buffer.committed')
   a.turn.task.work.define(criteria)
   await a.reply(operation(2,{action:'click',x:210,y:380,observations:[allMet[0]]}))
   await a.event('input_audio_buffer.committed')
   a.turn.hooks.planner=async({stage,work})=>{
     assert.equal(stage,'review')
     assert.equal(work.checks.length,2)
     return {verdict:'complete',checks:match?allMet:[{id:1,state:'missing',evidence:'实际标题不符'},allMet[1]],steps:[],next:'核对完毕'}
   }
   await a.reply(operation(3,{action:'click',x:500,y:808,observations:[allMet[1]],target:'进度条'}))
   assert.equal(a.state.actions.length,1)
   assert.equal(a.manager.current.status,match?'complete':'unverified')
   assert.ok(a.state.events.some(e=>e.event==='goal_review' && e.pending===(match?0:1)))
 }
})
test('partial review retains the contract and routes only gaps back to Omni',async t=>{
 const a=setup(t)
 const original=[{goal:'图层锁定',check:'图层旁有锁'},{goal:'透明度',check:'面板显示40%'}]
 await a.speak('把当前图层锁定并设置透明度为百分之四十')
 const stages=[]
 a.turn.hooks.planner=async({stage})=>{
   stages.push(stage)
   if(stage==='initial')return {criteria:original,verdict:'continue',steps:['核实图层'],next:'查看面板'}
   if(stages.length===2)return {criteria:original.slice(0,1),verdict:'continue',steps:['调整透明度'],next:'核实透明度',
     checks:[{id:1,state:'met',evidence:'锁形图标可见'},{id:2,state:'missing',evidence:'数值仍是70%'}]}
   return {verdict:'complete',steps:[],next:'已锁定并设为40%',checks:[{id:1,state:'met',evidence:'锁形图标可见'},{id:2,state:'met',evidence:'面板显示40%'}]}
 }
 const step=async(id,args)=>{
   if(a.turn.phase==='committing')await a.event('input_audio_buffer.committed')
   await a.reply(operation(id,args))
 }
 await step(1,{action:'click',x:20,y:50})
 await step(2,{action:'done',text:'已完成'})
 assert.deepEqual(a.turn.task.work.pending,['透明度'])
 assert.equal(a.turn.task.work.current,'调整透明度')
 await step(3,{action:'click',x:240,y:600})
 await step(4,{action:'done',text:'已完成'})
 assert.equal(a.manager.current.status,'complete')
 assert.deepEqual(stages,['initial','review','review'])
 assert.equal(a.state.actions.length,1)
 assert.doesNotMatch(JSON.stringify(a.state.events),/透明度|图层|40%/)
})

test('a failed hover with a verified result ends without a mouse-down',async t=>{
 const a=setup(t)
 await a.speak('把模式切换到深色')
 a.turn.task.work.define([{goal:'深色',check:'当前选中深色'}])
 a.turn.hooks.act=async()=>{throw Error('Uncertain target')}
 a.turn.hooks.planner=async()=>({verdict:'complete',steps:[],next:'已是深色',checks:[
   {id:1,state:'met',evidence:'深色选项旁有对勾'}]})
 await a.reply(operation(1,{action:'click',x:240,y:400}))
 assert.equal(a.state.actions.length,0)
 assert.equal(a.manager.current.status,'complete')
})
test('unknown evidence does not authorize success and reports contain counts only',async t=>{
 const a=setup(t)
 await a.speak('打开我的项目')
 const reports=[]
 a.turn.hooks.report=r=>reports.push(r)
 a.turn.hooks.planner=async()=>({criteria:[{goal:'私密目标',check:'核对名称'}],
   verdict:'continue',steps:['核实名称'],next:'等待显示',checks:[
     {id:1,state:'unknown',evidence:'名称当前被遮挡'}]})
 await a.reply(operation(1,{action:'done',text:'完成'}))
 assert.equal(a.turn.phase,'committing')
 assert.equal(a.state.actions.length,0)
 assert.ok(a.state.events.some(e=>e.event==='goal_review' && e.unknown===1))
 a.turn.end()
 assert.equal(reports[0].pending,1)
 assert.doesNotMatch(JSON.stringify(reports),/私密目标|名称/)
})
test('cancellation invalidates pending final verification',async t=>{
 const a=setup(t)
 await a.speak('打开我的项目')
 let resolve
 a.turn.hooks.planner=()=>new Promise(r=>resolve=r)
 const done=a.reply(operation(1,{action:'done',text:'完成'}))
 await tick()
 a.turn.end()
 resolve({criteria,verdict:'complete',steps:[],next:'已通过',checks:allMet})
 await done
 assert.equal(a.turn.phase,'closed')
 assert.ok(!a.state.messages.includes('已通过'))
})

import {dialogueLog} from '../src/agent/dialogue-log.mjs'
test('dialogue is opt-in, redacted, separate, bounded and persistent',t=>{
 const dir=mkdtempSync(join(tmpdir(),'journal-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const j=dialogueLog(dir,123)
 const write=text=>j.append({role:'user',kind:'speech',text,round:1,turn:2,image:'no',key:'no'})
 assert.equal(j.enabled,false)
 write('off')
 assert.throws(()=>readFileSync(j.file),/ENOENT/)
 assert.equal(j.set(true),true)
 assert.equal(dialogueLog(dir).enabled,true)
 for(const s of ['正常\n消息','验证码 135790','sk-example','my PASSWORD is test','ＡＰＩ Key is aaa'])write(s)
 const read=()=>readFileSync(j.file,'utf8').trim().split('\n').map(x=>JSON.parse(x))
 assert.equal(read()[0].text,'正常\n消息')
 assert.equal(read().length,5)
 assert.ok(read().slice(1).every(x=>x.text==='[疑似敏感内容已隐藏]'))
 assert.ok(read().every(x=>x.run===123 && !x.image && !x.key))
 writeFileSync(j.file,'x'.repeat(1024*1024))
 write('新文件')
 assert.equal(readFileSync(j.file+'.1').length,1024*1024)
 j.set(false)
 write('secret')
 assert.equal(read().length,1)
 assert.equal(dialogueLog(dir).enabled,false)
})
test('only final turns and accepted interruptions enter dialogue, no partial or ignored speech',async t=>{
 const a=setup(t),rows=[]
 a.turn.hooks.dialogue=r=>rows.push(r)
 await a.speak('明天星期几')
 await a.event('conversation.item.input_audio_transcription.completed',{transcript:'重复'})
 await a.reply({type:'message',content:[{text:'周三'}]})
 a.turn.resume()
 await a.event('input_audio_buffer.committed')
 await a.event('conversation.item.input_audio_transcription.delta',{text:'打开'})
 await a.event('conversation.item.input_audio_transcription.completed',{transcript:'打开浏览器'})
 await a.reply(launch)
 probe(t,a).transcribe('室友在聊天')
 await tick()
 probe(t,a).transcribe('停一下')
 await tick()
 assert.deepEqual(rows.map(x=>[x.role,x.round,x.kind]),[
  ['user',1,'speech'],['assistant',1,'complete'],['user',2,'speech'],['user',2,'pause'],['assistant',2,'stop']])
 assert.deepEqual(rows.slice(0,4).map(x=>x.text),['明天星期几','周三','打开浏览器','停一下'])
 assert.doesNotMatch(JSON.stringify(a.state.events),/明天星期几|室友在聊天|停一下/)
})

test('a skipped phase report still reaches grounding and final review without granting completion',async t=>{
 const a=setup(t)
 await a.speak('在收藏里找到目标视频，把进度条滑到一分钟')
 const w=a.turn.task.work
 w.define(criteria,'收藏')
 w.install(['打开网站','进入收藏','核对对象','确认页面','调整位置','核对结果'])
 for(const n of [1,2]){w.observe('页面变化','changed');assert.ok(w.report(n,'可见的页面依据'))}
 w.observe('出现播放器','changed')
 let grounded=0
 a.turn.hooks.ground=async action=>{grounded++;return {action,via:'slider'}}
 await a.reply(operation(1,{action:'click',target:'进度条',x:310,y:680,percent:25,confirmedStage:5,proof:'当前播放器已出现'}))
 assert.equal(grounded,1)
 assert.equal(a.state.actions.length,1)
 assert.equal(w.index,2)
 assert.equal(w.satisfied,false)
 assert.equal(w.boundary,'收藏')
 assert.ok(a.state.events.some(e=>e.event==='stage_deferred'&&e.reason==='ahead'&&e.expectedStage===3&&e.reportedStage===5))
 assert.ok(!a.state.events.some(e=>e.event==='correction'))
 assert.doesNotMatch(JSON.stringify(a.state.events),/当前播放器已出现/)
})
for(const unavailable of [false,true])test('repeated invalid reports realign once and preserve review, planner failure='+unavailable,async t=>{
 const a=setup(t)
 await a.speak('在我的列表里打开项目并调整显示比例')
 const w=a.turn.task.work
 w.define(criteria,'我的列表')
 w.install(['核对列表','查看项目','调整显示比例'])
 const calls=[]
 a.turn.hooks.planner=async context=>{
   calls.push(context.stage)
   if(context.stage==='review')return {verdict:'complete',next:'已核实',steps:[],checks:[
     {id:1,state:'met',evidence:'列表和项目标题均匹配'},{id:2,state:'met',evidence:'页面显示目标比例'}]}
   if(unavailable)throw Error('service')
   return {verdict:'continue',next:'只核实最终显示',steps:['核实剩余条件'],boundary:'其他区域'}
 }
 for(let i=1;i<=3;i++){
   if(a.turn.phase==='committing')await a.event('input_audio_buffer.committed')
   await a.reply(operation(i,{action:'click',x:i*120,y:200,confirmedStage:1,proof:'已完成'}))
   if(i===1)assert.deepEqual(calls,[])
 }
 assert.deepEqual(calls,['realign'])
 assert.equal(w.boundary,'我的列表')
 assert.equal(w.criteria.length,2)
 assert.equal(w.satisfied,false)
 assert.equal(w.current,unavailable?'核对列表':'核实剩余条件')
 assert.deepEqual(a.state.actions.map(x=>x.x),[120,240,360])
 if(a.turn.phase==='committing')await a.event('input_audio_buffer.committed')
 await a.reply(operation(4,{action:'done',text:'完成'}))
 assert.deepEqual(calls,['realign','review'])
 assert.equal(a.manager.current.status,'complete')
})
test('bad optional report cannot bypass source or UIA guard',async t=>{
 for(const action of [{action:'type',text:'输入内容'},{action:'click',target:'删除',x:333,y:222}]){
   const a=setup(t)
   await a.speak('在收藏里查找条目')
   const w=a.turn.task.work
   w.define(criteria,'收藏')
   w.install(['核对来源'])
   a.turn.hooks.ground=async()=>({blocked:true,reason:'重要按钮未确认'})
   await a.reply(operation(1,{...action,confirmedStage:3}))
   assert.equal(a.state.actions.length,0)
   assert.ok(a.state.events.some(e=>e.reason===(action.action==='type'?'boundary_blocked':'sensitive_control')))
 }
})

test('short repairs use explicit grammar and task context, never a fixed control list',()=>{
 const goal='在我的收藏里打开视频，静聊拖到一分钟'
 const context=goal+' 把播放进度拖到一分钟'
 for(const s of ['进度条','进度条，哎呦，我操，又是。']){
   const bare=classifySpeech(s,goal)
   assert.equal(bare.decision,'candidate')
   const r=classifySpeech(s,goal,{context})
   assert.equal(r.decision,'supplement')
   assert.equal(r.correction,true)
   assert.match(r.detail,/^用户纠正：进度条/)
 }
 assert.equal(classifySpeech('进度条',goal,{troubled:true}).decision,'supplement')
 assert.equal(classifySpeech('我说的是时间轴',goal).decision,'supplement')
 assert.equal(classifySpeech('我说的是时间轴',goal).detail,'用户纠正：时间轴')
 assert.equal(classifySpeech('不是静聊，是进度条',goal).decision,'supplement')
 assert.match(classifySpeech('不是静聊，是进度条',goal).detail,/进度条/)
 assert.equal(classifySpeech('不对，是桌面',goal).detail,'用户纠正：桌面')
 assert.equal(classifySpeech('进度条','在文档里写标题').decision,'candidate')
 assert.equal(classifySpeech('进度如何',goal).decision,'status')
 assert.equal(classifySpeech('进度条，停一下',goal).decision,'pause')
 assert.equal(classifySpeech('进度条，打开另一个软件',goal).decision,'ignore')
 assert.equal(classifySpeech('进度条拖到一分钟然后打开另一个软件',goal).decision,'ignore')
 const adjusted=classifySpeech('进度条，拖到一分钟',goal)
 assert.equal(adjusted.decision,'supplement')
 assert.equal(adjusted.detail,'用户纠正：进度条拖到一分钟')
 assert.equal(classifySpeech('时间轴滑到半分钟',goal).detail,'用户纠正：时间轴滑到半分钟')
 assert.equal(classifySpeech('两分钟',goal).decision,'supplement')
 assert.equal(classifySpeech('桌面',goal).decision,'candidate')
 assert.equal(classifySpeech('桌面',goal,{context:goal+' 桌面'}).decision,'supplement')
 assert.equal(classifySpeech('欢迎点赞关注',goal).decision,'ignore')
 assert.equal(classifySpeech('好的',goal).decision,'ignore')
 assert.equal(classifySpeech('亮度','帮我调节显示器亮度').decision,'candidate')
 assert.equal(classifySpeech('播放进度',goal).decision,'ignore')
 assert.equal(classifySpeech('播放进度',goal,{context}).decision,'candidate')
})
test('delayed planning allows observation and named navigation, not input or an obsolete completion',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器从我的收藏里找视频')
 a.turn.localEndpoint=true
 let finish
 a.turn.hooks.planner=()=>new Promise(r=>finish=r)
 await a.reply(launch)
 assert.equal(a.turn.phase,'committing')
 await a.event('input_audio_buffer.committed')
 await a.reply(operation(1,{action:'click',target:'我的收藏',x:630,y:320}))
 assert.equal(a.state.actions.length,1)
 await a.event('input_audio_buffer.committed')
 const writing=a.reply(type)
 await tick()
 assert.equal(a.state.actions.length,1)
 finish({verdict:'continue',boundary:'我的收藏',criteria,steps:['核实对象'],next:'核实目标'})
 await writing
 assert.equal(a.state.actions.length,1)
 assert.equal(a.turn.task.work.boundary,'我的收藏')
 assert.match(JSON.stringify(a.turn.socket.sent),/核实对象/)
})
test('speech probes allow local grounding and idle observation but a stop still vetoes input',async t=>{
 const a=setup(t)
 await a.speak('在列表里找一个项目')
 const background=probe(t,a)
 await a.reply(operation(1,{action:'wait',ms:150}))
 assert.equal(a.state.actions[0]?.name,'wait')
 await a.event('input_audio_buffer.committed')
 let grounded=false
 a.turn.hooks.ground=async action=>{grounded=true;return {action,via:'coordinates'}}
 const attempt=a.reply(operation(2,{action:'click',x:100,y:200,target:'列表'}))
 await tick()
 assert.ok(grounded)
 assert.equal(a.state.actions.length,1)
 const stop=probe(t,a)
 background.transcribe('你们等一下')
 stop.transcribe('停止操作')
 await attempt
 assert.equal(a.turn.phase,'closed')
 assert.equal(a.state.actions.length,1)
})
test('repair during parallel launch preserves browser and rejects late plan, resume observes during revision',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器在收藏里点开视频静聊拖到一分钟')
 a.turn.localEndpoint=true
 let saved,finish
 a.turn.hooks.planner=()=>new Promise(r=>finish=r)
 a.turn.hooks.revise=m=>saved=m
 await a.reply(launch)
 probe(t,a,{troubled:true}).transcribe('进度条，哎呦，我操，又是。')
 await tick()
 finish({criteria,steps:['旧计划'],next:'旧计划',verdict:'continue'})
 await tick()
 assert.ok(saved)
 assert.equal(saved.task.launches.length,1)
 assert.deepEqual(saved.task.work.changes,['用户纠正：进度条'])
 assert.equal(saved.task.advice,null)
 const b=setup(t,a.manager)
 b.turn.restore(saved)
 let fail
 b.turn.hooks.planner=()=>new Promise((_,reject)=>fail=reject)
 await b.connect()
 assert.equal(b.turn.phase,'committing')
 assert.match(JSON.stringify(b.turn.socket.sent),/用户纠正：进度条/)
 fail(new Error('quota'))
 await tick()
 assert.equal(b.turn.phase,'committing')
 assert.equal(b.state.launches,0)
})
test('a long background utterance commits its probe at the capped prefix',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器然后搜索音乐')
 const p=new SpeechCheck({Socket,endpoint:'unused',key:'unused',goal:a.turn.goal,maxBlocks:4,log() {}})
 t.after(()=>p.close())
 assert.ok(a.turn.checkSpeech(p))
 const emit=(type,extra={})=>p.ws.emit('message',JSON.stringify({type,...extra}))
 emit('session.created')
 emit('session.updated')
 for(let i=0;i<5;i++)p.audio(Buffer.alloc(3200,1))
 assert.equal(p.finished,true)
 assert.equal(p.ws.sent.filter(x=>x.type==='input_audio_buffer.append').length,4)
 assert.equal(p.ws.sent.filter(x=>x.type==='input_audio_buffer.commit').length,1)
 emit('conversation.item.input_audio_transcription.completed',{transcript:'你们先聊'})
 assert.equal((await p.result).decision,'ignore')
})
test('a pending background probe releases an explicit click after the short wait limit',async t=>{
 const a=setup(t)
 await a.speak('在列表里找一个项目')
 a.turn.speechWait={quick:20,click:20,input:20}
 probe(t,a)
 await a.reply(operation(1,{action:'click',x:100,y:200,target:'列表'}))
 assert.equal(a.state.actions.length,1)
 assert.ok(a.state.events.some(e=>e.event==='speech_wait_limit'))
})
test('a plan delay allows goal-named clicks and a ready plan adds no extra round',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器在我的收藏里点开贝多芬病毒这个视频')
 a.turn.localEndpoint=true
 let finish
 a.turn.hooks.planner=()=>new Promise(r=>finish=r)
 await a.reply(launch)
 assert.equal(a.state.launches,1)
 await a.event('input_audio_buffer.committed')
 await a.reply(operation(1,{action:'click',x:300,y:420,target:'贝多芬病毒'}))
 assert.equal(a.state.actions.length,1)
 assert.equal(a.turn.task.work.criteria.length,0)
 finish({criteria,verdict:'continue',steps:['检查视频'],next:'查看视频'})
 for(let i=0;i<10 && !a.turn.backgroundPlan?.settled;i++)await tick()
 await a.event('input_audio_buffer.committed')
 await a.reply(operation(2,{action:'click',x:200,y:300,target:'我的收藏'}))
 assert.equal(a.state.actions.length,2)
 assert.equal(a.turn.task.work.criteria.length,2)
 assert.ok(!a.state.events.some(e=>e.event==='planner_barrier'))
})
test('a delayed plan does not block an explicit slider click',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器然后调整视频进度条到一分钟')
 a.turn.localEndpoint=true
 let finish
 a.turn.hooks.planner=()=>new Promise(r=>finish=r)
 await a.reply(launch)
 await a.event('input_audio_buffer.committed')
 await a.reply(operation(1,{action:'click',x:500,y:800,percent:60}))
 assert.equal(a.state.actions.length,1)
 assert.equal(a.state.actions[0].percent,60)
 finish({criteria,verdict:'continue',steps:['核对进度'],next:'核对进度'})
 await tick()
})
test('planner failure does not add a round before the first action',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器然后搜索音乐')
 a.turn.localEndpoint=true
 let calls=0
 a.turn.hooks.planner=async()=>{calls++;throw Error('quota')}
 await a.reply(launch)
 assert.equal(a.state.launches,1)
 assert.equal(calls,1)
 assert.doesNotMatch(JSON.stringify(a.turn.socket.sent),/规划暂不可用/)
})
test('a short candidate is forwarded and only applied when the model adopts it',async t=>{
 const a=setup(t)
 await a.speak('打开浏览器找视频')
 let saved
 a.turn.hooks.revise=m=>{saved=m}
 const {transcribe}=probe(t,a)
 transcribe('桌面')
 await tick()
 assert.equal(a.turn.pendingCorrection,'桌面')
 const next=a.reply(operation(1,{action:'click',x:100,y:200,target:'桌面',correction:'桌面'}))
 await tick()
 assert.equal(a.state.actions.length,0)
 assert.ok(saved)
 assert.deepEqual(saved.task.work.changes,['用户纠正：桌面'])
 await next
 assert.equal(a.turn.phase,'closed')
})
