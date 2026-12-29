import { canCompare } from '../vision/comparison.mjs'
import { staleTarget } from '../agent/work-state.mjs'
import { screenEffect } from '../agent/screen-effect.mjs'
import { actionFeedback, recordObservation } from '../agent/action-feedback.mjs'
import { recordMiss } from '../vision/click-refinement.mjs'
import { linkProgress } from './transport.mjs'

// Compare reference, dispatch and feedback frames before projecting an action receipt.
export async function handleFeedback(turn, {action, proposal, grounding, expected, call, mutating, receipt}) {
  // Execute the first action immediately while the VAD session is still in
  // its auto mode. Switch to manual mode in parallel with the fresh capture,
  // because only a tool follow-up needs to attach a new screenshot.
  let switching = null
  if (turn.autoVad && turn.vadEnabled) {
    switching = turn.setTurnDetection(false).catch(error => error)
  }
  // A: actor reference. B: freshest same-surface sample before input.
  // C: fenced feedback. Never count A -> B as an effect of B -> C.
  const before=mutating?receipt.before:turn.frame
  const next = await turn.nextFrame(before,action)
  if (switching) {
    const error = await switching
    if (error) return turn.stopFor('vad','无法切换到操作模式，请重新开启对话')
    if (turn.phase === 'closed') return
  }
  if (!next || turn.phase === 'closed') return
  if (turn.task.launchWindow != null && next.foreground !== turn.task.launchWindow)
    return turn.stopFor('focus','目标应用已失去焦点，后续操作已暂停。')
  let local
  if(action.name==='click' && turn.hooks.localEffect){
    try { local=await turn.hooks.localEffect(before,next,action) } catch {}
    if(turn.phase==='closed')return
    if(local)turn.log('cv_local',{effect:local})
  }
  const effect = screenEffect(before, next, action.name === 'wait' ? turn.task.point : action)
  const drift=mutating?(staleTarget(turn.frame,before,action)||receipt.drift):undefined
  if (mutating) recordDispatch(turn, {before, next, action, proposal, grounding, effect, local, drift, receipt})
  recordObservation(turn.task, {
    action, mutating, expected, effect, local, windowChanged:turn.frame.foreground!==next.foreground
  })
  turn.corrections=0
  const staticMs=turn.job.authority.observed(effect)
  turn.log('action_feedback',{requestId:receipt.requestId,action:action.name,effect})
  if(effect==='changed' && action.name!=='move'){
    if(mutating)turn.task.replans=0
  }
  turn.inFlight=false
  if(turn.task.stalled===2 || turn.task.idle===2)void turn.advise('repair',next)
  if(mutating) turn.recovering=false
  if(mutating && effect==='changed')linkProgress(turn)
  // Omit typed text, speech audio and screenshots from the continuation summary.
  if (mutating) turn.job.remember({name:action.name,key:action.key,target:action.target?.slice(0,60),effect,
    ...(action.name==='click'?{x:Math.round(action.x),y:Math.round(action.y),local}:{})})
  turn.manager?.save(turn,'running')
  if(turn.pendingControl){turn.log('observed',{action:action.name,effect});turn.frame=next;return turn.applyControl()}
  const remaining = turn.task.remaining(turn.goal || turn.goalDraft)
  if(action.name==='draw_path')turn.log('stroke',{count:action.points.length,effect})
  const outcome = actionFeedback({
    action, steps:turn.steps, grounding, effect, local, drift, feedbackWindow:next.feedbackWindow,
    drawing:turn.task.strokeStats.describe(), mark:turn.visual.lastMiss?.mark, remaining,
    last:turn.task.last, stalled:turn.task.stalled, idle:turn.task.idle, staticMs
  })
  if (outcome.pending && mutating && turn.steps > 1)
    turn.hooks.caption?.('第 ' + turn.steps + ' 步 · 待核对：' + outcome.pending.join('、'))
  if (outcome.inactiveMs !== undefined && staticMs >= 60000) {
    turn.job.authority.resetIdle()
    turn.frame=next
    if(!turn.semantic)return turn.complete('持续没有观察到进展，请核对画面。','stalled')
    return turn.resolveTask([call],'长时间未观察到可见进展，请核对实际状态。','stalled')
  }
  const supplement=turn.attachContext(outcome,before,next,action,drift,effect,local)
  // Waiting without another input is read-only, just like zoom. Advance
  // only an existing reference. A newly observed event has priority.
  if(action.name==='wait'&&turn.historyEnabled)
    turn.hooks.advanceLook?.(turn.frame,next)
  turn.log('observed',{action:action.name,effect})
  turn.output(call,outcome)
  await turn.observe(next,supplement)
}

function recordDispatch(turn, {before, next, action, proposal, grounding, effect, local, drift, receipt}) {
  const work = turn.task.work
  const window={frameId:turn.frame.frameId,beforeId:before.frameId,afterId:next.frameId,
    preAgeMs:receipt.preAgeMs,
    duringDecision:drift||undefined,afterInput:effect}
  work.lastWindow=window
  turn.cleanResult=false
  turn.identifying=false
  const returned=turn.job.contextMemory.receipt(receipt,action,window,local,work.revision,next,turn.hooks.windowState)
  const change=turn.job.contextMemory.windowEvidence(next,work.revision)
  if(change)turn.log('previous_window',{requestId:receipt.requestId,status:change.previous})
  const nearby=turn.job.contextMemory.clicks.record(receipt,action,next,work.revision,effect,local)
  if(nearby)turn.log('nearby_click',{requestId:receipt.requestId,count:nearby})
  if(action.name==='click')turn.log('window_transition',{requestId:receipt.requestId,
    sameWindow:before.foreground===next.foreground,related:returned,reason:returned?'returned':'observed'})
  turn.visual.reviewReference=canCompare(action)&&Number.isSafeInteger(before.frameId)?
    turn.frameRef(before):undefined
  turn.log('effect_window',{...window,reason:drift,action:action.name,effect})
  turn.visual.lastMiss = recordMiss({
    job:turn.job, action, before, next, proposal, drift, effect, local, grounding,
    historyEnabled:turn.historyEnabled, log:(event,data)=>turn.log(event,data)
  })
}
