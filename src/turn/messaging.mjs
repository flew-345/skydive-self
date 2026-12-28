import { desktopModel } from '../provider-broker/deepseek-desktop.mjs'
import { decisionContext } from '../agent/decision-context.mjs'
import { DecisionError } from '../provider-broker/desktop-response.mjs'
import { setTimeout as delay } from 'node:timers/promises'

// Route one outbound event and track its diagnostic metadata. Never log raw PCM or images.
export function appendAudio(turn, bytes, source='voice') {
  if (bytes.length) turn.send('input_audio_buffer.append',{audio:bytes.toString('base64')},bytes.length,source)
}

// R2 still counts the audio timeline of an observation in its telemetry.
// These entries never reach ASR. Do not allocate PCM buffers or encode them.
export function accountAudio(turn, size, source='silence') {
  if (size) turn.send('input_audio_buffer.append',{},size,source)
}

function requestDecision(turn) {
  const ds = turn.channels.decisions
  const socket=turn.socket,epoch=turn.ownerEpoch
  const {signal, images, size, readScope, frameIds} = ds.snapshot()
  const current=()=>socket===turn.socket&&!signal.aborted&&epoch===turn.task.epoch&&turn.phase==='reply'
  const {state, spoken, mode} = decisionContext(turn.job, turn.frame, {
    semantic:turn.semantic, pendingVoiceEdit:turn.pendingVoiceEdit, readScope,
    current:turn.manager?.current, waiting:turn.waiting
  })
  try{addVisualRecords(turn,ds,state,readScope)}catch{
    turn.visual?.observations?.clear()
    turn.log('visual_context',{status:'unavailable',reason:'records'})
  }
  const recent = state.recentClicks
  if (recent) {
    // Diagnostics only. Measure consecutive steady samples across points
    // without making a claim about their identity or controlling the actor.
    let stable=0
    const points=new Set()
    for(let i=recent.length-1;i>=0;i--){
      const r=recent[i]
      if(r.screen!=='unchanged'||r.local!=='unchanged')break
      stable++
      points.add(r.dispatched.join(','))
    }
    turn.log('click_context',{count:recent.length,related:!!recent.at(-1)?.nearby,
      stable,different:points.size,frameId:turn.frame?.frameId})
  }
  turn.log('desktop_request',{model:desktopModel,images,steps:turn.steps,count:spoken.length,
    tile1:frameIds?.[0],tile2:frameIds?.[1],tile3:frameIds?.[2],tile4:frameIds?.[3],
    frameId:turn.frame?.frameId,width:size?.width,height:size?.height,scale:turn.frame?.scaleFactor})
  const started=performance.now(),revision=turn.task.work.revision
  const elapsed=()=>Math.round(performance.now()-started)
  let retried=false,answered=false
  const refresh=async fields=>{
    const valid=()=>current()&&!turn.pendingControl&&!turn.control&&!turn.inFlight&&
      turn.task.work.revision===revision
    if(!valid()||!turn.nextFrame)return
    const before=turn.frame
    turn.log('desktop_retry',{...fields,elapsed:elapsed(),frameId:before?.frameId})
    if(fields.stage==='http'||fields.stage==='transport')await delay(300,null,{signal})
    if(!valid())return
    const fresh=await turn.nextFrame()
    if(!valid()||!fresh)return
    if(!before?.foreground||before.id!==fresh.id||before.foreground!==fresh.foreground||
       before.visualGeneration!==fresh.visualGeneration){
      throw new DecisionError('refresh','surface_changed',false)
    }
    if(!fresh.image)throw new DecisionError('refresh','missing_image',false)
    try{turn.hooks?.refreshReferences?.(before,fresh)}catch{turn.log('visual_context',{status:'unavailable',reason:'refresh'})}
    // A retry can outlive the recall window. Re-offer only surviving IDs
    // on the refreshed frame, even when its pixels have not changed.
    if(state.visualEvents){
      delete state.visualEvents
      try{
        const remaining=turn.hooks?.visualEvents?.(fresh,revision)
        if(remaining?.length)state.visualEvents=remaining
      }catch{turn.log('visual_context',{status:'unavailable',reason:'records'})}
    }
    turn.frame=fresh
    retried=true
    turn.log('desktop_request',{model:desktopModel,images:images||1,frameId:fresh.frameId,
      tile1:frameIds?.[0],tile2:frameIds?.[1],tile3:frameIds?.[2],tile4:frameIds?.[3],
      previousId:before.frameId,elapsed:elapsed(),retry:true,changed:before.image!==fresh.image})
    return fresh
  }
  ds.decide(turn.sessionOptions(false),state,spoken,mode,refresh).then(response=>{
    if(!current())return
    answered=true
    if(retried)turn.log('desktop_recovered',{elapsed:elapsed(),frameId:turn.frame?.frameId})
    turn.log('desktop_answer',{model:desktopModel,count:response.output.length,inputTokens:response.usage?.prompt_tokens,outputTokens:response.usage?.completion_tokens,
      cachedTokens:response.usage?.prompt_tokens_details?.cached_tokens??response.usage?.prompt_cache_hit_tokens})
    return turn.receive(JSON.stringify({type:'response.done',response}),true)
  }).catch(err=>{
    if(!current())return
    const error=err instanceof DecisionError?err.fields:
      {stage:answered?'receive':'request',reason:answered?'delivery_error':'internal_error'}
    turn.log('desktop_error',{...error,elapsed:elapsed(),retry:retried})
    const label=error.reason==='http_error'?'服务返回 HTTP '+error.httpStatus:
      error.reason==='surface_changed'?'重取画面时窗口已变化':
      error.reason==='timeout'?'请求超时':error.stage==='transport'?'网络传输中断':
      error.stage==='reply'||error.stage==='decode'?'回复不完整或格式异常':
      answered?'回复处理异常':'请求处理异常'
    turn.stopFor('provider_error','DeepSeek 主控'+label+'（'+error.reason+'）'+
      (retried?'，已重试一次。':'。'))
  })
}

function addVisualRecords(turn,ds,state,readScope){
  const observations=turn.visual?.observations
  if(!turn.historyEnabled||turn.pendingVoiceEdit||readScope?.justWaited)observations?.clear()
  else if(observations){
    const revision=turn.task.work.revision
    const events=turn.hooks.visualEvents?.(turn.frame,revision)
    if(events?.length)state.visualEvents=events
    const reads=observations.project(turn.frame,revision,ds.images,turn.sequence)
    if(reads){
      state.visualReads=reads
      const last=reads.recent.at(-1)
      if(last.requestId===turn.sequence)turn.log('visual_reads',{
        frameId:turn.frame.frameId,requestId:last.requestId,count:reads.reads,status:last.status,
        previousId:last.readFrame,historyAge:last.readAgeMs,historyOffset:last.offsetMs,
        pointX:last.aim?.[0],pointY:last.aim?.[1],
        sameCrop:last.sameCrop,sameScreen:last.sameScreen})
    }
  }
}

export function send(turn, type, data = {}, bytes = 0, source = 'voice') {
  if (turn.phase === 'closed') return
  const requestId=++turn.sequence
  const event_id='sky_'+requestId
  if (type === 'response.create') {
    requestDecision(turn)
  } else if (type === 'input_audio_buffer.commit' && !turn.channels.voice) {
    const socket=turn.socket
    queueMicrotask(()=>{if(turn.socket===socket&&turn.phase==='committing')
      turn.receive('{"type":"input_audio_buffer.committed"}',true).catch(()=>turn.stopFor('provider_error','观察提交失败'))})
  } else {
    const wire = turn.channels.route(type, data, source)
    if (wire) turn.socket.send(JSON.stringify({event_id, type, ...wire}))
  }
  if(type==='response.create'){
    turn.awaitingReply=true
    turn.decisionStart=performance.now()
  }
  const fields = turn.media.record(event_id, requestId, type, bytes, source)
  if(type==='input_audio_buffer.commit'||type==='input_audio_buffer.clear'){
    turn.media.reset()
    if(type==='input_audio_buffer.commit')turn.log('media_commit',{...fields,speechId:turn.speechEntry?.id})
  }
}
