import { faultCode, reasonName } from '../agent/diagnostics.mjs'
import { changedFraction } from '../agent/work-state.mjs'
import { diagnose, remember } from '../agent/recovery.mjs'
import { requestsAction } from '../agent/task-progress.mjs'
import { validateAction } from '../agent/action-validator.mjs'
import { reconcileContact } from '../agent/action-feedback.mjs'
import { refinementFor } from '../vision/click-refinement.mjs'
import { interruptedAction, unsent } from './recovery.mjs'
import { finishReply } from './completion.mjs'
import { handleFeedback } from './feedback.mjs'

// The only tool execution path. No model calls between final input selection and authority.send.
function recordProgress(turn, work, action, {rows, reported, proof}) {
  if(rows!==undefined && work.criteria.length && action.name!=='ask'){
    const checked=work.evaluate(rows)
    if(checked){
      work.update(checked)
      turn.log('goal_observed',{count:checked.length,pending:work.pending.length})
    }
  }
  // A stage report is optional metadata, never an action permission or a goal check.
  if(reported!==undefined && work.current && !['done','ask'].includes(action.name)){
    if(work.report(reported,proof))turn.log('stage_confirmed',{count:reported})
    else {
      turn.log('stage_deferred',{...work.stageIssue,action:action.name})
    }
  }
}

export async function executeAction(turn, calls, call, decoded) {
  const {result, evidence, boundaryProof, inspectOnChange, expected} = decoded
  turn.proposal = result.ok ? {name:result.action.name} : null
  if(result.ok && result.action.name==='click')turn.proposal=result.action
  if (!result.ok) {
    const {hint,detail,action}=decoded.formatError
    turn.log('action_format',{action,detail})
    return turn.correct(calls,hint,'tool_format',detail)
  }
  let grounding
  const proposal = result.action
  if (proposal.name === 'click' && proposal.x === undefined && proposal.y === undefined &&
      typeof proposal.target === 'string' && proposal.target.trim() && proposal.target.length <= 120 &&
      typeof turn.hooks.ground === 'function') {
    let resolved
    try { resolved = await turn.hooks.ground({...proposal}, turn.frame) } catch {}
    if (turn.phase === 'closed') return
    if (resolved?.via !== 'unique-label' || resolved.action?.name !== 'click')
      return turn.correct(calls,'请同时给出 x、y 两个 0 到 1000 的数字坐标。仅有名称无法可靠定位。','label_unresolved')
    result.action = {...proposal,x:resolved.action.x,y:resolved.action.y}
    grounding = resolved.via
  }
  const check = validateAction(result.action, turn.frame.bounds)
  if (!check.ok) {
    if (result.action.name === 'key') return turn.correct(calls,'此按键不可用，Esc 为用户保留的全局急停键。未发送按键，请根据画面选择其他操作。','key_blocked')
    const {detail,hint}=diagnose(result.action)
    return turn.correct(calls,'参数无效。'+hint,'invalid_parameters',detail)
  }
  let action = check.action
  const work=turn.task.work
  recordProgress(turn, work, action, decoded)
  const issue=turn.job.authority.restriction(turn,action,boundaryProof)
  if(issue){
    if(issue.ask)turn.log('authority_block',{reason:issue.reason,action:action.name})
    if(issue.ask)return turn.askFor(issue.reason,issue.text,calls)
    return turn.correct(calls,issue.text,issue.reason)
  }
  if (action.name === 'ask') {
    turn.log('ask')
    turn.output(call, {ok:true})
    return turn.semantic?turn.askUser(action.text):turn.complete(action.text,'ask')
  }
  if(!turn.semantic && action.name==='done' && turn.goal && !turn.steps && !turn.hasTask && !requestsAction(turn.goal)){
    turn.output(call,{ok:false,reason:'没有待完成的桌面任务'})
    return turn.complete('我在听。','chat')
  }
  if (action.name === 'done') turn.log('done_request')
  if (action.name === 'done') return finishReply(turn, action.text, call, evidence)
  if (!grounding && action.name === 'click' && typeof turn.hooks.ground === 'function') {
    let resolved
    // Refinement applies only to a NEW request from the actor, never a replay.
    const retry = refinementFor({
      last:turn.visual.lastMiss, job:turn.job, frame:turn.frame,
      current:turn.liveFrame ?? turn.frame, action
    })
    try { resolved = await turn.hooks.ground({...action}, turn.frame,retry) } catch {}
    if (turn.phase === 'closed') return
    grounding = resolved?.via ?? 'coordinates'
    const checked = validateAction(resolved?.action ?? resolved, turn.frame.bounds)
    if(checked.ok && checked.action.name==='click')action={...action,x:checked.action.x,y:checked.action.y}
  }
  if (turn.phase === 'closed'||turn.ownerEpoch!==turn.task.epoch) return
  return dispatch(turn, {action, proposal, grounding, inspectOnChange, expected, call})
}

async function dispatch(turn, {action, proposal, grounding, inspectOnChange, expected, call}) {
  const mutating = !['wait','move'].includes(action.name)
  if(mutating)turn.visual.clickPair=null
  if (action.name!=='wait' && turn.holding){
    const started=Date.now()
    const limit=['type','key','drag','draw_path'].includes(action.name)?turn.speechWait.input:turn.speechWait.click
    if(!await turn.waitForSpeech(limit))return
    turn.log('speech_barrier',{action:action.name,ms:Date.now()-started})
  }
  if(turn.phase==='closed')return
  if(turn.pendingControl)return turn.applyControl()
  if(turn.ownerEpoch!==turn.task.epoch)return
  // An explicit conditional tool request from the actor is the only way to
  // turn a proposed click into an observation. Never veto a plain click.
  if(inspectOnChange && turn.semantic && turn.liveFrame?.time>turn.frame.time &&
     turn.job.authority.sameDisplay(turn.frame,turn.liveFrame) &&
     turn.frame.foreground===turn.liveFrame.foreground &&
     changedFraction(turn.frame,turn.liveFrame,proposal.x==null?action:proposal)>.42){
    const fresh=turn.liveFrame
    turn.log('conditional_inspect',{frameId:turn.frame.frameId,latestId:fresh.frameId,action:'click'})
    const observation={ok:true,delivered:false,observationOnly:true,
      instruction:'按你的条件只观察，未发出本次点击。附近出现变化，结合上一操作的实际结果重新选择。'}
    const context=turn.attachContext(observation,fresh,fresh,action,'target')
    turn.output(call,observation)
    return turn.observe(fresh,context)
  }
  let receipt
  try {
    receipt=turn.job.authority.send(turn,call,action,{grounding,proposal})
    if(receipt.reason)return unsent(turn, receipt,call)
    const sent=await receipt.result
    if(turn.phase==='closed')return
    // One ephemeral keyframe, never copied into the task store or event log.
    if(mutating&&turn.hooks.planner){
      try{turn.visual.beforeActionImage=receipt.before.image}catch{turn.visual.beforeActionImage=undefined}
    }
    const actual = reconcileContact(action, proposal, sent, turn.frame.bounds)
    if (actual.contact) receipt.contact = actual.contact
    action = actual.action
  } catch (err) {
    if(err.inputDiagnostic?.delivery==='not_sent')turn.inFlight=false
    if(err.message==='Speech interruption')
      return interruptedAction(turn, call,action.name,err.inputDiagnostic?.delivery==='not_sent')
    const cause=err.inputDiagnostic?.reason||faultCode(err)
    turn.log('action_failed',{cause,kind:action.name==='click' && err.message==='Uncertain target'?'location':'execution',action:action.name,reason:err.message==='Uncertain target'?'uncertain':'input'})
    remember(turn.task,'input','stop',action.name)
    if(action.name==='draw_path')return turn.stopFor(cause,'绘制已暂停，请核对画布范围、鼠标位置和前台窗口。')
    return turn.stopFor(cause,'操作已暂停（'+reasonName(cause)+'）。请核对当前画面。')
  }
  if (turn.phase === 'closed') return
  if (mutating) {
    turn.task.launchWindow = null
  }
  return handleFeedback(turn, {action, proposal, grounding, expected, call, mutating, receipt})
}
