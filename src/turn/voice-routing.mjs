import { VoiceContext, recallEdit } from '../provider-broker/voice-context.mjs'
import { linkProgress } from './transport.mjs'
import { cancelAdvice } from './advice.mjs'

// Background speech detection and ordered handoff. Only the active owner can adopt an edit.
export function checkSpeech(turn, check,marker) {
  if(!turn.working || (turn.pendingControl && turn.pendingControl!=='supplement')) {check.close();return false}
  // Multiple utterances may finish filtering in the opposite order.
  const order=++turn.sequence
  if(turn.semantic)turn.routing.set(check,{check,marker,order})
  const previous=turn.check
  turn.check=check
  if(previous) {
    turn.earlierChecks??=new Set()
    turn.earlierChecks.add(previous)
  }
  turn.log(turn.semantic?'voice_routing':'hold')
  check.result.then(result=>{
    if(['closed','ready'].includes(turn.phase))return
    if(turn.check===check)turn.check=null
    turn.earlierChecks?.delete(check)
    turn.routing.delete(check)
    if(turn.semantic){
      if(turn.ownerEpoch!==turn.task.epoch || turn.control)return
      // Even a stray legacy control word has no authority over a PCM task.
      const voice=check.takeVoice?.()
      if(result.decision==='forward' && voice?.length){
        turn.edits.push({order,marker,voice})
        turn.log('voice_queued',{probeId:marker?.probeId,audioMs:voice.length*100,reason:result.reason})
      }
      turn.routeVoice()
      return
    }
    const action=turn.job.authority.speech(turn,result.decision)
    if(!['ignore','candidate'].includes(action))turn.dialogue('user',action,result.transcript)
    if(action==='candidate'){
      turn.pendingCorrection=(result.detail||result.transcript||'').trim().slice(0,160)
      turn.candidateDelivered=false
      if(!turn.holding && !turn.inFlight && turn.pendingControl==='supplement')return turn.applyControl()
      turn.log('correction_candidate',{count:1})
      turn.log(turn.holding?'still_waiting':'release',{intent:action})
      return
    }
    if(action==='supplement'){
      if(turn.pendingControl && turn.pendingControl!=='supplement')return
      turn.edits.push({order,text:result.detail||result.transcript})
      turn.pendingControl=action
      cancelAdvice(turn)
      if(!turn.inFlight && !turn.holding)turn.applyControl()
      return
    }
    if(['pause','cancel','confirm'].includes(action)) {
      turn.pauseReason=result.reason
      if(turn.pendingControl!=='cancel') turn.pendingControl=action
      if(!turn.inFlight)turn.applyControl()
      return
    }
    if(action==='status'){
      const message=turn.manager.describe()
      turn.dialogue('assistant','status',message)
      turn.hooks.notice?.(message)
    }
    if(!turn.holding&&!turn.inFlight&&turn.pendingControl==='supplement')return turn.applyControl()
    turn.log(turn.holding?'still_waiting':'release',{intent:action})
  })
  return true
}

export function routeVoice(turn) {
  if(!turn.edits.length || turn.speechBlocked || turn.pendingVoiceEdit || turn.control ||
     (turn.pendingControl && turn.pendingControl!=='supplement'))return
  turn.pendingControl='supplement'
  cancelAdvice(turn)
  if(!turn.inFlight && turn.job.active)turn.applyControl()
}

export function speechContext(turn) {
  const w=turn.task.work
  if(turn.semantic){
    // Already bounded at ingestion (goal 1200, up to 16 amendments of
    // 160, question 480). Keep conditions at the end of long requests.
    // No visual guesses, captions, screenshot text, typed payloads or plans.
    const context=[
      turn.goal?'主会话记下的原要求\n'+turn.goal:'主会话暂未写出目标，可能相关的话请保留。',
      w.changes.length?'主会话记下的补充（按时间顺序）\n'+w.changes.join('\n'):'',
      turn.job.question?'待回答的问题\n'+turn.job.question:'',
      turn.trail.length?'最近派发过的动作类型（不代表成功）\n'+turn.trail.slice(-4).map(t=>t.name).join('、'):''
    ].filter(Boolean).join('\n')
    turn.log('voice_route_context',{goalChars:turn.goal.length,contextChars:context.length,count:w.changes.length})
    return context
  }
  const pending=turn.task.remaining(turn.goal).slice(0,3).join('、')
  // Provide the same actor's in-scope intent, never captions, image text
  // or a control instruction derived from screen content.
  return [turn.goal?'原要求 '+turn.goal.slice(0,400):'',
    w.changes.length?'最近补充 '+w.changes.slice(-3).join('、').slice(-220):'',
    pending?'暂记待办 '+pending.slice(0,120):'',w.current,...w.phases,...w.criteria.map(c=>c.goal+' '+c.check),
    ...turn.trail.slice(-4).map(t=>t.target||t.name||'')].filter(Boolean).join(' ').slice(0,2000)
}

export function speechTroubled(turn) {
  return !!(turn.task.rejected || turn.task.stalled>=2 || turn.task.idle>=2 ||
    turn.task.work.stageIssue || turn.corrections>=2)
}

export function applyControl(turn) {
  const action=turn.pendingControl
  if(action==='supplement' && (turn.speechBlocked || (turn.semantic && (!turn.job.active || turn.pendingVoiceEdit))))return
  turn.pendingControl=null
  if(!action || ['closed','ready'].includes(turn.phase))return
  if(!turn.semantic || action!=='supplement')turn.log('control_applied',{intent:action})
  if(action==='supplement'){
    const edits=turn.edits.splice(0).sort((a,b)=>a.order-b.order)
    const voice=edits.flatMap(e=>e.voice||[])
    const changes=edits.map(e=>e.text).filter(Boolean)
    cancelAdvice(turn)
    // Receiving sound changes the socket owner, not the user's requirements.
    // Never silently truncate an utterance and present its tail as a command.
    if(voice.length>550)return turn.askUser('连续说话太长，请再说一下要补充的内容。')
    const job=voice.length ? turn.manager?.save(turn,'running') : turn.manager?.revise(turn,changes)
    if(!job || !turn.hooks.revise)
      return turn.stopFor('voice_handoff','已暂停，请核对剩余要求。')
    const epoch=turn.ownerEpoch
    if(voice.length)turn.log('voice_handoff',{count:edits.length,audioMs:voice.length*100})
    else turn.log('task_revision',{count:changes.length,revision:job.task.work.revision})
    const original=job.direct&&!job.goal?turn.voiceMemory:undefined
    if(original)turn.voiceMemory=new VoiceContext()
    const marker=edits.findLast(e=>e.voice?.length)?.marker
    const edit=marker?.savedEdit??(marker && turn.hooks.editFrame?.(marker))
    // Transfer later listeners without waiting for them. A check is owned
    // by one live socket actor at a time; callbacks on the old owner exit.
    const probes=[...turn.routing.values()].map(({check,marker})=>({check,
      marker:{...marker,savedEdit:marker?.savedEdit??turn.hooks.editFrame?.(marker)}}))
    const segments=edits.map(e=>({probeId:e.marker?.probeId,at:e.marker?.at,ms:e.voice?.length*100}))
    if(probes.length){
      turn.check=null
      turn.earlierChecks?.clear()
      turn.log('voice_transfer',{count:probes.length})
    }
    turn.end(undefined,true)
    if(!turn.manager.canAttach(job,epoch) ||
        turn.hooks.revise(job,epoch,voice,original,edit,voice.length?{segments,probes}:undefined)===false)
      for(const p of probes)p.check.close()
    return
  }
  if(action==='cancel'){
    turn.control=true
    turn.manager.clear()
    return turn.stopFor('speech_cancel','已取消当前任务。')
  }
  if(action==='pause' && !['addressed','stop','possible_change'].includes(turn.pauseReason))
    return turn.stopFor('speech_check','听到插话，没能确认你的意思，已暂停。请点“继续”或重新说明要求。')
  turn.stopFor('speech_pause',action==='confirm'?'已暂停原任务。请说出完整新指令，或说“继续刚才的任务”。':'已暂停。可点“继续”或说“继续刚才的任务”。')
}

export async function waitForSpeech(turn, limitMs=0) {
  const deadline=limitMs>0?Date.now()+limitMs:0
  while(turn.hearing && turn.phase!=='closed') {
    const pending=[turn.check,...(turn.earlierChecks??[])].find(p=>p?.awaitingEdit) ?? turn.check ?? turn.earlierChecks?.values().next().value
    if(!pending)break
    if(!deadline || pending.awaitingEdit){await pending.result;continue}
    const left=deadline-Date.now()
    if(left<=0){turn.log('speech_wait_limit',{ms:limitMs});break}
    let timer
    const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(false),left)})
    const done=await Promise.race([pending.result.then(()=>true),timeout])
    clearTimeout(timer)
    if(!done){
      if(turn.phase==='closed')break
      if(pending.awaitingEdit||turn.speechHeld)continue
      if(turn.hearing){turn.log('speech_wait_limit',{ms:limitMs});break}
    }
  }
  if(turn.pendingControl && !turn.inFlight)turn.applyControl()
  return turn.phase!=='closed' && turn.ownerEpoch===turn.task.epoch
}

export function consumeVoice(turn, answer,control=false,waiting=false) {
  const memory=turn.job.contextMemory,entry=turn.speechEntry,blocks=turn.editAudio
  turn.revisionVoice=turn.editAudio=turn.speechEntry=null
  turn.pendingVoiceEdit=false
  linkProgress(turn)
  if(!memory.heard(entry,answer,turn.task.work.revision,control))return
  for(const seg of entry.segments)turn.log('voice_ack',{speechId:entry.id,probeId:seg.probeId,status:entry.state})
  if(entry.state==='missing'){
    turn.unrecorded=entry
    // A task cue may legitimately have no answer. For the immediately
    // following wait only, keep a short reference to its original sound.
    if(waiting && turn.visual.pendingSpeechView && blocks?.length<=64){
      turn.visual.waitClip={blocks,frameId:turn.visual.pendingSpeechView.frameId,until:Date.now()+12000}
    }
    const options=turn.hooks.voiceContext && {...turn.hooks.voiceContext,endpoint:turn.endpoint,
      context:[turn.goal,...turn.task.work.changes.slice(-3)].join('\n')}
    void recallEdit(memory,entry,blocks,options).then(()=>{
      if(memory.active)turn.log('voice_supplement',{speechId:entry.id,status:entry.state})
    })
  }
}
