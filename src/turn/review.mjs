import { inspectGuide, reviewGuide } from '../agent/turn-context.mjs'
import {archiveMs} from '../agent/history-window.mjs'
import { staleTarget } from '../agent/work-state.mjs'
import { recallGoal } from './activity.mjs'
import { cancelAdvice, takeAdvice } from './advice.mjs'

// Visual review or re-identification on the current task. Keep the original requirement across refresh.
// These are existing model decision boundaries, not a second reviewer.
// Keep local capture running. Carry IDs across rotation, never an action or
// a screenshot; reacquire both frames against the live owner on arrival.

export function freshView(turn, kind,current,reference,clip) {
  if(!turn.historyEnabled || !turn.hooks.visualContext || turn.hooks.planner ||
     turn.hearing || !current?.foreground || !turn.goal || turn.goal.length>1200 ||
     turn.pendingControl || turn.pendingVoiceEdit || turn.inFlight || turn.job.uncertain ||
     turn.ownerEpoch!==turn.task.epoch || turn.phase==='closed')return false
  // Do not erase the only copy of an unsummarized instruction just to
  // remove an old hypothesis. The next ordinary handoff carries the gap.
  const listen=kind==='identify' && clip && clip.frameId===reference?.frameId && Date.now()<clip.until
  if(turn.unrecorded && !listen){
    turn.log('context_kept',{kind,reason:'speech_gap',speechId:turn.unrecorded.id})
    return false
  }
  turn.visual.cleanRead={kind,reference,revision:turn.task.work.revision,clip:listen?clip:null}
  turn.frame=current
  turn.continuing=true
  turn.vadEnabled=false
  turn.corrections=0
  turn.task.stalled=turn.task.idle=0
  turn.log('rotation_start',{reason:kind,count:turn.turnCount})
  turn.connect()
  return true
}

export function rebuild(turn, fresh) {
  const {kind,reference,revision,clip}=turn.visual.cleanRead
  const job=turn.job
  const identify=kind==='identify'
  let past
  if(reference && reference.revision===revision && revision===turn.task.work.revision &&
     reference.id===fresh.id && reference.foreground===fresh.foreground &&
     reference.visualGeneration===fresh.visualGeneration){
    try{
      const sample=turn.hooks.recall(identify?'speech':'reference',reference,fresh)
      if(sample?.image && sample.frameId===reference.frameId && sample.ageMs>=0 &&
         sample.ageMs<=archiveMs && sample.image!==fresh.image &&
         (identify?sample.source==='speech':sample.source==='event'))
        past=turn.alignPast({...sample,kind},fresh)
    }catch{}
  }
  const source=past?(identify?'第一张为说话时的参考图':'第一张为操作之前的参考图')+
    '，距今约 '+Math.round(past.ageMs)+' 毫秒。最后一张为当前全屏。':'只提供当前全屏，之前的画面不可用。'
  const replay=clip && clip.until>Date.now()?clip.blocks:null
  const justWaited=identify && turn.task.work.observations.at(-1)?.action==='wait'
  const text=(identify?inspectGuide:reviewGuide)+source+
    (justWaited?'本次发言后只有等待和观察，先前的输入早于这次发言。':'')+
    (replay?'重放的是等待前的历史语音，只用于理解原来的指代和任务信号。':'')
  // Pass the provenance separately; requestDecision will project the task once,
  // at send time, so the normal snapshot cannot reintroduce old hypotheses.
  turn.send('conversation.item.create',{readScope:{kind,justWaited},
    item:{type:'message',role:'user',content:[{type:'input_text',text}]}})
  turn.log('context_rebuilt',{kind,previousId:past?.frameId,latestId:fresh.frameId,
    hasBefore:!!past,count:turn.task.work.changes.length,contextChars:text.length})
  turn.visual.cleanRead=null
  turn.cleanResult=kind==='review'
  turn.identifying=justWaited
  job.contextMemory.isolate(turn.task.work)
  return turn.observe(fresh,past,replay)
}

export async function resolveTask(turn, calls,claim,reason,message) {
  const t=turn.task,w=t.work
  const prior=t.dialogueReview
  const latest=w.observations.at(-1)
  const again=prior?.version===w.revision && (prior.at===w.observation ||
    (prior.reason===reason && latest?.effect==='unchanged' && t.replans>0))
  const pending=t.remaining(turn.goal)[0]
  const nextQuestion=()=>{
    if(reason==='blocked' || !t.activeSteps&&!t.launches.length)
      return turn.askFor('no_progress','我还没能执行这一步。你能指出目标的位置，或告诉我可以换哪个入口吗？',calls)
    const label=pending?'「'+pending.slice(0,90)+'」':latest?.action==='click'?'刚才点击后的结果':'上一步的结果'
    return turn.askFor('result_unclear','我还不能确认'+label+'。你看到预期的变化了吗？如果没有，请告诉我还缺哪一步。',calls)
  }
  if(again){
    turn.log('review_unresolved',{reason,observation:w.observation})
    return nextQuestion()
  }
  if(!turn.frame)return nextQuestion()
  turn.phase='checking'
  turn.timeout(32000)
  // A repair suggestion belongs to a different question than completion.
  cancelAdvice(turn)
  t.advice=null
  const review=t.dialogueReview={version:w.revision,at:w.observation,reason,claim:claim.slice(0,240)}
  t.beginReview(t.activeSteps+t.launches.length,claim)
  turn.log('review',{reason,reviews:t.reviewCount})
  turn.manager.save(turn,'thinking')
  turn.hooks.caption?.('正在对照操作前后的画面，检查还缺哪一步…')
  const fresh=await turn.nextFrame()
  if(!fresh||turn.phase==='closed')return
  if(fresh.foreground!==turn.frame.foreground||fresh.id!==turn.frame.id)
    return turn.askFor('focus','当前窗口已经切换。你希望我在哪个窗口继续？',calls)
  const problem=reason==='revision'?'有新的语音信息，按时间核对要求和实际结果。':'当前结果待核对。'
  await recallGoal(turn)
  if(turn.phase==='closed'||turn.ownerEpoch!==t.epoch)return
  if(!turn.goal&&!t.activeSteps&&!t.launches.length)return nextQuestion()
  // The live actor still has the voice. Only a separately injected test/
  // research advisor can add a wait; the desktop build has no advisor.
  if(turn.hooks.planner&&turn.goal)await turn.advise('resolve',fresh,problem+'助手先前的说法，未经核实。'+claim.slice(0,180))
  if(turn.phase==='closed'||turn.ownerEpoch!==t.epoch||w.revision!==review.version)return
  const waited=turn.holding||!!turn.hooks.planner
  if(turn.holding&&!await turn.waitForSpeech(turn.speechWait.input))return
  if(turn.pendingControl)return turn.applyControl()
  const latestFrame=waited?await turn.nextFrame():fresh
  if(!latestFrame||turn.phase==='closed'||turn.ownerEpoch!==t.epoch||w.revision!==review.version)return
  if(turn.pendingControl)return turn.applyControl()
  if(latestFrame.foreground!==fresh.foreground||latestFrame.id!==fresh.id)
    return turn.askFor('focus','核对时窗口发生了变化。你希望我在哪个窗口继续？',calls)
  if(waited && t.advice && staleTarget(fresh,latestFrame,{name:'review'})){
    turn.log('advisor_discard',{reason:'stale',discussion:t.advice.discussion})
    t.advice=null
  }
  if(turn.pendingVoiceEdit)return turn.askFor('voice_unclear','请再说一下刚才要修改的部分。',calls)
  turn.manager.save(turn,'running')
  if(['effect','revision','pending','finish'].includes(reason) &&
     turn.freshView('review',latestFrame,turn.visual?.reviewReference))return
  const hint={ok:false,review:true,reason:turn.identifying?
    '本次声音交付后只有等待和观察。请核实当前要求是否仍缺操作，不能用更早的动作证明本次完成。':problem,
    instruction:reviewGuide,
    ...(reason==='revision'?{originalGoal:turn.goal,changes:w.changes.slice(-3),recent:turn.trail.slice(-4)}:{})}
  turn.log('review_returned',{reason,hasText:!!claim,frameId:latestFrame.frameId})
  if(calls.length){
    for(const c of calls)turn.output(c,hint)
  }else{
    const data={...hint,plannerSuggestion:takeAdvice(turn)}
    turn.send('conversation.item.create',{item:{type:'message',role:'user',content:[{type:'input_text',
      text:'本轮复核记录。'+JSON.stringify(data)}]}})
  }
  turn.corrections=0
  t.stalled=t.idle=0
  return turn.observe(latestFrame)
}
