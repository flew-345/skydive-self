import test from 'node:test'
import assert from 'node:assert/strict'
import { accountAudio, send } from '../src/turn/messaging.mjs'
import { SpeechInput } from '../src/main/speech-input.mjs'
import { desktopHooks } from '../src/main/desktop-hooks.mjs'
import { TurnChannels } from '../src/provider-broker/turn-channels.mjs'
import { MediaTrace } from '../src/provider-broker/media-trace.mjs'
import { sessionFor } from '../src/provider-broker/realtime-tools.mjs'
import { desktopRequest } from '../src/provider-broker/deepseek-request.mjs'
import { parseToolRequest, decodeAction } from '../src/agent/tool-request.mjs'
import { assessCompletion } from '../src/agent/completion.mjs'
import { TaskSession } from '../src/agent/task-state.mjs'
import { TurnEvidence, frameReference, recentComparison } from '../src/vision/turn-evidence.mjs'

test('a partial interruption cannot reach the ordinary microphone turn', () => {
  const log = [], probes = [], clips = []
  class Probe {
    constructor(settings) { this.settings=settings }
    audio(bytes) { this.bytes=bytes }
    close() { this.closed=true }
    finish() { this.finished=true }
  }
  const input=new SpeechInput(event=>log.push(event),Probe)
  const owner={
    working:true, goal:'原目标', speechContext:()=>'更新后的目标',
    checkSpeech:(probe,marker)=>probes.push({probe,marker}),
    audio:data=>clips.push(data), finish:()=>clips.push('finish')
  }
  const at=Date.now()
  assert.equal(input.begin(owner,'mock',at,6),undefined)
  input.audio(owner,new Uint8Array([1]))
  input.begin(owner,'mock',at,7)
  input.audio(owner,new Uint8Array([2]))
  assert.ok(input.finish(owner))
  assert.deepEqual(clips,[])
  assert.deepEqual(log,['speech_discard'])
  assert.ok(probes[0].probe.closed && !probes[0].probe.finished)
  assert.deepEqual(probes[1].marker,{at,generation:7,probeId:2})
  assert.equal(probes[1].probe.settings.context,'更新后的目标')
  assert.deepEqual(probes[1].probe.bytes,Buffer.from([2]))
  assert.ok(probes[1].probe.finished)
  owner.working=false
  assert.deepEqual(input.begin(owner,'mock',at,7),{speechAt:at})
  input.audio(owner,new Uint8Array([3]))
  input.finish(owner)
  assert.deepEqual(clips,[Buffer.from([3]),'finish'])
})

test('only speech and ASR configuration cross the speech socket boundary', () => {
  const seen=[]
  const c=new TurnChannels({collect:(type,data)=>seen.push(type),reset(){}})
  const output=c.route('session.update',{session:{tools:[{}],instructions:'private',audio:{input:{}}}})
  assert.deepEqual(JSON.parse(JSON.stringify(output)),{session:{audio:{input:{}}}})
  for (const type of ['input_image_buffer.append','conversation.item.create']) {
    assert.equal(c.route(type,{image:'secret'}),undefined)
  }
  assert.deepEqual(seen,['input_image_buffer.append','conversation.item.create'])
  assert.throws(()=>c.route('unknown',{}))
  for (const source of ['silence','history']) {
    assert.equal(c.route('input_audio_buffer.append',{audio:'old'},source),undefined)
  }
  assert.equal(c.voice,false)
  assert.deepEqual(c.route('input_audio_buffer.append',{audio:'new'},'voice'),{audio:'new'})
  assert.equal(c.voice,true)
  c.reset()
  assert.equal(c.voice,false)
})

test('ASR commit and transcript pair in either order and never across owners', () => {
  const c=new TurnChannels({reset(){}})
  const commit={type:'input_audio_buffer.committed',item_id:'1'}
  const words={type:'conversation.item.input_audio_transcription.completed',item_id:'1',transcript:'  打开  '}
  for (const [first,last] of [[commit,words],[words,commit]]) {
    c.speech.append('voice')
    assert.equal(c.speech.accept(first),undefined)
    assert.deepEqual(c.speech.accept(last),{...commit,recognized:'打开'})
    assert.equal(c.voice,false)
  }
  c.speech.append('revision')
  c.speech.accept(commit)
  assert.equal(c.speech.accept({...words,item_id:'0'}),undefined)
  assert.equal(c.voice,true)
  c.reset()
  assert.equal(c.speech.accept(words),undefined)
})

test('media diagnostic metadata is bounded, does not retain pixels in receipts and resets image identity', () => {
  const m=new MediaTrace()
  const frame={frameId:33,image:'sensitive-image',foreground:7,time:Date.now(),raw:'sensitive-data'}
  m.record('s1',1,'input_audio_buffer.append',3200,'voice')
  m.record('s2',2,'input_image_buffer.append')
  m.frame(frame)
  assert.ok(m.repeated(frame))
  assert.equal(m.repeated({...frame,foreground:8}),false)
  m.record('s3',3,'input_audio_buffer.append',6400,'silence')
  const info=m.info({event_id:'s3'})
  assert.equal(info.frameId,33)
  assert.equal(info.spokenMs,100)
  assert.equal(info.audioMs,300)
  assert.doesNotMatch(JSON.stringify(info),/sensitive|foreground/)
  m.reset()
  assert.equal(m.repeated(frame),false)
  assert.equal(m.info({event_id:'s3'}).matched,true)
  for(let i=4;i<=51;i++)m.record('s'+i,i,'session.update')
  assert.equal(m.info({event_id:'s3'}).matched,false)
  assert.equal(m.info({event_id:'s4'}).matched,true)
})

test('each task mode gets its own tool projection without modifying the shared template', () => {
  const session=sessionFor(false,true,true,true,true)
  const before=structuredClone(session)
  const packet=mode=>desktopRequest(session,{
    state:{}, context:[], recent:[], spokenInOrder:['测试'], mode,
    images:['detail','screen'], screenSize:{width:1280,height:720}
  })
  const action=body=>body.tools.find(t=>t.function.name==='desktop_action').function.parameters
  const question=packet('question')
  assert.ok(action(question).required.includes('continuePrevious'))
  assert.ok(action(packet('edit')).properties.answer)
  const normal=packet('current')
  assert.equal(action(normal).properties.continuePrevious,undefined)
  assert.equal(action(normal).properties.answer,undefined)
  assert.match(normal.messages[1].content.at(-1).image_url.url,/screen$/)
  assert.deepEqual(session,before)
})

test('read-only calls and executable fields are kept separate from model annotations', () => {
  const args=Object.freeze({action:'click',x:123,y:456,goal:'目标',note:'进度',expected:'变化'})
  const look=parseToolRequest({name:'look',arguments:args})
  assert.equal(look.args.action,'inspect')
  assert.equal(look.args.expected,undefined)
  const request=parseToolRequest({name:'desktop_action',arguments:args})
  const {result,expected}=decodeAction(request.args)
  assert.ok(result.ok)
  assert.equal(request.note,'进度')
  assert.equal(expected,'变化')
  assert.equal(result.action.expected,undefined)
  assert.equal(request.args.expected,'变化')
  assert.equal(decodeAction({...request.args,unknown:true}).result.ok,false)
})

test('a review assessment reads the task without changing its observation clock or pending goals', () => {
  const t=new TaskSession().task
  t.work.setOpen(['还未完成'])
  const before=structuredClone(t.work)
  const result=assessCompletion(t,{goal:'任务',claim:'已完成',explicit:true})
  assert.ok(result.bare && result.check.uncertain)
  assert.equal(result.decision.hasEvidence,false)
  assert.deepEqual(structuredClone(t.work),before)
})

test('pinned evidence cannot follow a different window, generation, or revision', () => {
  const memory=new TurnEvidence()
  const frame={id:1,foreground:2,frameId:5,visualGeneration:3,image:'detail',time:10,raw:{},bounds:{width:800}}
  for(const change of [{id:7},{foreground:9},{visualGeneration:4},{revision:2}]) {
    assert.ok(memory.pin(frame,1))
    assert.equal(memory.pinnedFor(frame,1).image,'detail')
    assert.equal(memory.pinnedFor({...frame,...change},change.revision??1),undefined)
    assert.equal(memory.pinnedFor(frame,1),undefined)
  }
  const ref=frameReference(frame,1)
  assert.ok(!('image' in ref) && !('raw' in ref))
  assert.notEqual(ref.bounds,frame.bounds)
  memory.clickPair={ref,at:10,image:'pair'}
  assert.ok(recentComparison(memory,frame,1))
  assert.ok(recentComparison(memory,{...frame,time:15010},1))
  assert.equal(recentComparison(memory,{...frame,time:15011},1),undefined)
  memory.lastMiss={sample:'old'}
  memory.pendingLookback={reference:ref}
  memory.clear()
  assert.deepEqual(memory,new TurnEvidence())
})

test('desktop hooks observe only their own feed and resolve the active cancellation signal at dispatch', async () => {
  const logs=[],frame={id:42}
  const owner={log:(event,data)=>logs.push({event,data})}
  const feed={owner,read:()=>frame,memory:{generation:2,editAt:at=>at}}
  let signal=new AbortController().signal
  const hooks=desktopHooks({owner:()=>owner,feed,runtime:()=>({signal}),log:owner.log})
  assert.equal(await hooks.capture(),frame)
  assert.equal(hooks.editFrame({generation:2,at:10}),10)
  feed.owner={}
  await assert.rejects(hooks.capture(),/No frame/)
  assert.equal(hooks.editFrame({generation:2,at:10}),undefined)
  signal=AbortSignal.abort()
  await assert.rejects(hooks.act({name:'wait',ms:0},frame),{name:'AbortError'})
  assert.equal(logs.at(-1).event,'input_result')
  assert.equal(logs.at(-1).data.delivery,'not_sent')
})

test('accounting for a historical observation does not create a new ASR turn', () => {
  const emitted=[]
  const turn={channels:new TurnChannels({}),media:new MediaTrace(),sequence:0,
    socket:{send:raw=>emitted.push(raw)},send(...args){send(this,...args)}}
  accountAudio(turn,32000)
  accountAudio(turn,3200,'history')
  assert.equal(turn.media.audioBytes,35200)
  assert.equal(turn.channels.voice,false)
  assert.deepEqual(emitted,[])
})

test('vision proposes and traces a point but only one authority send can reach the mock driver', async () => {
  const job=new TaskSession()
  const bounds={x:100,y:10,width:1001,height:501}
  let cursor={x:30,y:40}
  const events=[],sent=[],traces=[]
  const screen={getPrimaryDisplay:()=>({id:1,bounds,scaleFactor:1}), getCursorScreenPoint:()=>cursor}
  const panel={getNativeWindowHandle:()=>Buffer.alloc(8),getBounds:()=>({x:110,y:20,width:10,height:10})}
  const driver={foreground:()=>5, cursor:()=>cursor, forWindow:()=>({
    move:p=>{cursor=p},click:()=>sent.push(cursor)
  })}
  const frame={id:1,frameId:2,foreground:5,bounds,scaleFactor:1,time:Date.now(),visualTime:Date.now()}
  const owner={job, task:job.task, frame, ownerEpoch:job.bind(),phase:'acting'}
  const feed={owner,latest:frame}
  owner.hooks=desktopHooks({
    owner:()=>owner,feed,screen,grounder:()=>null,pointer(){},
    runtime:()=>({screen,driver,panel,signal:new AbortController().signal}),
    log:(event,data)=>events.push({event,data}),recordClick:data=>traces.push(data)
  })
  owner.log=owner.hooks.log
  const proposal={name:'click',x:400,y:300,button:'left',count:1}
  const picked=await owner.hooks.ground(proposal,frame)
  assert.equal(sent.length,0)
  const action=()=>job.authority.send(owner,{call_id:'one'},picked.action,{proposal,grounding:picked.via})
  const receipt=action()
  const result=await receipt.result
  assert.deepEqual(result.sentPoint,{x:500,y:160})
  owner.inFlight=false
  assert.equal(action().reason,'duplicate')
  assert.deepEqual(sent,[result.sentPoint])
  assert.equal(traces.length,1)
  const dispatch=events.find(e=>e.event==='dispatch').data
  assert.equal(dispatch.clickId,events.find(e=>e.event==='vision_start').data.clickId)
  assert.deepEqual([dispatch.finalX,dispatch.finalY],[500,160])
  assert.equal(events.find(e=>e.event==='input_result').data.delivery,'sent')
})
