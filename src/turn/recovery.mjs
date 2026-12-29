import { faultCode } from '../agent/diagnostics.mjs'
import { category, remember, recoveryContext, redirect } from '../agent/recovery.mjs'
import { requestsAction } from '../agent/task-progress.mjs'
import { screenEffect } from '../agent/screen-effect.mjs'

// Interrupted or invalid requests, transport-safe retry and feedback capture.
export async function interruptedAction(turn, call,action,notSent) {
  if(turn.phase==='closed'||turn.ownerEpoch!==turn.task.epoch)return
  turn.inFlight=!notSent
  turn.log('speech_block',{action,uncertain:turn.inFlight})
  if(turn.pendingControl==='cancel'||turn.pendingControl==='pause')return turn.applyControl()
  // Once a gesture may have started, retire it without replay or handoff.
  if(!notSent)return turn.stopFor('speech_interrupt','输入可能只完成了一部分。请核对画面后说明剩余要求。')
  if(turn.hearing&&!await turn.waitForSpeech())return
  if(turn.pendingControl)return turn.applyControl()
  if(!turn.job.authority.owns(turn))return
  const fresh=await turn.nextFrame()
  if(!fresh||!turn.job.authority.owns(turn))return
  if(fresh.foreground!==turn.frame.foreground||fresh.id!==turn.frame.id)
    return turn.stopFor('focus','当前窗口已变化，请核对。')
  turn.output(call,{ok:false,reason:'刚才的输入未发出。请查看最新画面，自主选择下一步。'})
  return turn.observe(fresh)
}

export function unsent(turn, {reason,requestId},call) {
  if(reason==='retired')return
  turn.log('authority_block',{reason,requestId})
  if(reason==='focus')return turn.stopFor('focus','输入窗口已变化，请核对窗口。')
  if(reason==='uncertain')return turn.stopFor('pending_input','上次输入结果不明，请核对当前画面。')
  // A retransmission is a transport event. Do not debit a model repair.
  turn.output(call,{ok:false,duplicate:true,reason:'同一请求已经派发，请依据最新画面决定下一步。'})
  return retry(turn)
}

export function retry(turn) {
  turn.phase = 'reply'
  turn.timeout(35000)
  turn.calls.clear()
  turn.text = ''
  turn.send('response.create')
}

export async function correct(turn, calls, reason, code='other', detail) {
  turn.task.rejected=true
  const count=++turn.corrections
  const kind=category(code)
  const action=turn.proposal?.name
  const active=!!(turn.manager && turn.goal && (turn.steps || requestsAction(turn.goal)))
  // A failed proposal does not consume a task-wide allowance. Only a sustained period with no usable tool request needs help.
  const repairMs=turn.job.authority.repair()
  const refresh=count===2 && (['location','effect'].includes(kind) || (active && kind==='parameters')) &&
    turn.frame && (active || (turn.steps>0 && (!turn.autoVad || !turn.vadEnabled)))
  const restart=active && count===4 && turn.task.failures.slice(-3).every(f=>f.kind==='parameters') && kind==='parameters' && turn.goal.length<=1200 &&
    turn.frame?.foreground && !turn.inFlight && !turn.holding && !turn.pendingControl && !turn.task.resetForParameters
  let strategy='repair'
  if(repairMs>=30000)strategy='stop'
  else if(restart)strategy='restart'
  else if(refresh)strategy='refresh'
  else if(count>=3 || kind==='planning' || kind==='effect')strategy='replan'
  const entry=remember(turn.task,code,strategy,action,detail)
  turn.log('correction',{...entry,count,reason:code})
  if(count===2 && ['planning','effect','location'].includes(kind))
    void turn.advise('repair',turn.frame)
  turn.manager?.save(turn,'running')
  if(strategy==='restart'){
    // A transport refresh retains the goal and the elapsed repair time.
    turn.task.resetForParameters=true
    turn.recovering=turn.continuing=true
    turn.vadEnabled=false
    turn.hooks.caption?.('参数连续出错，正在保留进度并重新规划…')
    try{return turn.connect()}catch{return turn.stopFor('reconnect_failed','无法重新连接，已保留任务进度。')}
  }
  if(strategy==='stop'){
    turn.log('correction_limit',{reason:code})
    if(turn.semantic && turn.job.active && !turn.inFlight)return turn.resolveTask(calls,reason,'blocked')
    return turn.stopFor('retry_limit','已暂停。'+reason.split('。')[0]+'。请核对目标后再继续。')
  }
  const context=recoveryContext(turn.task,turn.goal || turn.goalDraft)
  let advice=reason+' 本步没有执行。'
  if(strategy==='replan')advice+=redirect
  else if(refresh)advice+='根据最新截图重新定位。'+redirect
  turn.hooks.caption?.(refresh?'正在重新查看目标位置…':strategy==='replan'?'正在换一种操作方法…':'正在重新核对操作…')
  if (refresh) {
    turn.phase='checking'
    if(turn.autoVad && turn.vadEnabled){
      try{await turn.setTurnDetection(false)}catch{return turn.stopFor('vad','无法切换到操作模式，已暂停。')}
      if(turn.phase==='closed')return
    }
    const fresh=await turn.nextFrame()
    if(!fresh || turn.phase==='closed')return
    if(fresh.foreground!==turn.frame.foreground || fresh.id!==turn.frame.id)
      return turn.stopFor('focus','重新定位时窗口已变化，已暂停。')
    turn.log('correction_refresh',{reason:code,effect:screenEffect(turn.frame,fresh,turn.task.point)})
    if(action==='click' && turn.hooks.locateText && turn.proposal.target && kind!=='parameters'){
      let point
      try{point=await turn.hooks.locateText(turn.proposal,fresh)}catch{}
      if(turn.phase==='closed')return
      turn.log('ocr',{reason:point?'unique':'unresolved'})
      if(point){
        context.textCandidate=point
        advice+='textCandidate 是局部文字位置线索，归属由你结合画面判断。'
      }
    }
    for(const call of calls)turn.output(call,{ok:false,reason:advice,...context})
    return turn.observe(fresh)
  }
  for (const call of calls) turn.output(call, {ok:false,reason:advice,...context})
  retry(turn)
}

export function captureFailure(turn, error,message) {
  const code=faultCode(error)
  turn.log('capture_failure',{reason:code})
  turn.stopFor(code==='unknown_error'?'capture_failed':code,message)
}

export async function nextFrame(turn, before,action,budget) {
  try {
    const start=performance.now()
    let frame
    try{frame=await turn.hooks.capture(before,action,budget)}
    catch(error){
      const authority=turn.job.authority
      if(!authority.canRefreshFeedback(turn,before,action,error))throw error
      turn.log('feedback_retry',{reason:'capture_focus',action:action.name})
      // The racing capture was discarded by VisionFeed. Fence the new read
      // after delivery again, without calling an input hook or reusing pixels.
      frame=await turn.hooks.capture(before,action,0)
      if(turn.phase==='closed'||turn.ownerEpoch!==turn.task.epoch)return
      if(!authority.sameDisplay(before,frame))throw error
      turn.log('feedback_recovered',{action:action.name,sameWindow:before.foreground===frame.foreground})
    }
    if(before)turn.log('feedback_frame',{action:action?.name,frameId:frame.frameId,captureMs:frame.captureMs,
      sourceMs:frame.sourceMs,sampleMs:frame.sampleMs,previewMs:frame.previewMs,intervalMs:frame.intervalMs,
      nativeCapture:frame.nativeCapture,presentLagMs:frame.presentLagMs,scaleWorkerMs:frame.scaleWorkerMs,
      ...frame.feedbackWindow,fenceMs:frame.fenceMs,feedbackReads:frame.feedbackReads,ms:Math.round(performance.now()-start)})
    return frame
  }
  catch(error) {
    if(turn.phase==='closed'||turn.ownerEpoch!==turn.task.epoch)return
    if(turn.pendingControl==='cancel'||turn.pendingControl==='pause')return turn.applyControl()
    captureFailure(turn, error,before&&turn.inFlight?'输入已经发出，但没能取得稳定画面。请核对结果，避免重复操作。':'无法确认最新屏幕，已暂停后续操作')
  }
}
