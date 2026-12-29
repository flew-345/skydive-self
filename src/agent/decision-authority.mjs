import {staleTarget} from './work-state.mjs'
import {wantsDrawing} from './stroke-stats.mjs'

// One per task, independent of the socket and of revisions to the goal.
// Never cache arguments, pixels or an executable closure in the receipt book.
const consequential=/^(?:删除|发送|付款|支付|授权|delete|send|pay|authorize)$/iu
const editing=a=>a.name==='type'||(a.name==='key'&&['ENTER','CTRL+V','SHIFT+ENTER'].includes(a.key))
const passive=new Set(['move','wait'])
const elapsed=()=>performance.now()

export class DecisionAuthority {
  #responses=new Set()
  #receipts=new Map()
  #sequence=0
  #silence
  #static
  #repair

  seenResponse(id,socketResponses){
    return !!id && (this.#responses.has(id)||socketResponses.has(id))
  }
  acceptResponse(id,socketResponses){
    if(!id)return true
    // One task can span several sockets. One socket can span several tasks.
    if(this.seenResponse(id,socketResponses))return false
    socketResponses.add(id)
    this.#responses.add(id)
    return true
  }

  // A stop or a user correction invalidates any prepared proposal synchronously.
  activeOwner(turn){
    return turn.job.authority===this && turn.ownerEpoch===turn.task.epoch &&
      turn.phase!=='closed' && !turn.control
  }
  owns(turn){return this.activeOwner(turn) && !turn.pendingControl}

  interrupted(turn){
    // A forwarded sound is not a stop. Finish an already issued gesture
    // before handing it off. Physical cancellation still retires the owner.
    if(turn.semantic && turn.inFlight && turn.pendingControl==='supplement')return !this.activeOwner(turn)
    return !this.owns(turn)||turn.speechHeld
  }

  // Only the post-delivery observation is recoverable. No input, source
  // frame or partially prepared operation is replayed across a focus change.
  canRefreshFeedback(turn,before,action,error){
    return !!(before && action && turn.inFlight && this.owns(turn) && error?.message==='Focus changed')
  }
  sameDisplay(before,after){
    return !!after?.foreground && before.id===after.id && before.scaleFactor===after.scaleFactor &&
      ['x','y','width','height'].every(k=>before.bounds?.[k]===after.bounds?.[k])
  }

  // Only legacy transcript clients interpret classifier words as controls.
  speech(turn,decision){
    if(turn.semantic)return 'ignore'
    if(decision==='cancel')return 'cancel'
    if(turn.pendingControl && turn.pendingControl!=='supplement')return 'ignore'
    if(decision==='hold')return 'pause'
    return decision
  }

  voiceCommand(turn,calls){
    if(!turn.semantic || (!turn.pendingVoiceEdit && (turn.steps||turn.hasTask)))return
    let command
    for(const call of calls){
      if(call.name!=='task_control')continue
      let cmd
      try{cmd=(typeof call.arguments==='string'?JSON.parse(call.arguments):call.arguments)?.command}catch{}
      if(cmd==='cancel')return cmd
      if(cmd==='pause'||(calls.length===1 && ['status','resume'].includes(cmd)))command=cmd
    }
    return command
  }

  // A description of the goal can be supplied later. Editing actions still
  // use the same permission checks and action validator as every other turn.
  canBegin(turn,request){
    if(turn.waiting||turn.manager.current?.uncertain)return false
    const action=request.args?.action
    return !!request.launch || (typeof action==='string' && !['done','ask'].includes(action))
  }

  // These are permission and representation constraints, never a judgement
  // about which object is correct. This precedes advisory local grounding.
  restriction(turn,a,proof){
    const work=turn.task.work
    if(a.name==='click' && consequential.test(a.target?.trim()??''))
      return {reason:'sensitive_control',ask:true,text:'这一步涉及敏感操作，请你亲自处理。处理好后告诉我是否继续。'}
    if(a.name==='key' && a.key==='CTRL+L' && !turn.hooks.isBrowser?.(turn.frame))
      return {reason:'browser_focus',text:'只有已确认的浏览器窗口可用 CTRL+L。请先核对当前窗口。'}
    if(work.boundary && editing(a) && !work.allowsInput(proof,a))
      return {reason:'boundary_blocked',text:'输入必须在用户授权的范围内，请核实焦点并提供 boundaryProof。'}
    // Transcript-only clients do not receive the primary model's voice context.
    if(!turn.semantic && a.name==='draw_path' && !wantsDrawing(turn.goal))
      return {reason:'stroke_intent',text:'没有确认明确的绘图要求。请先询问。'}
  }

  // Only this method enters either OS hook. No await from ownership check to handoff.
  send(turn,call,action,{index=0,grounding,proposal}={}){
    if(!this.owns(turn))return {reason:'retired'}
    const launch=action.name==='launch'
    if(turn.inFlight||turn.job.uncertain)return {reason:'uncertain'}
    if(turn.task.launchWindow!=null && turn.task.launchWindow!==turn.frame.foreground)
      return {reason:'focus'}
    // Snapshot only a reference here, never retain any pixels in the receipt map.
    const live=turn.liveFrame
    const before=live && live.time>=turn.frame.time && this.sameDisplay(turn.frame,live) &&
      turn.frame.foreground===live.foreground ? live : turn.frame
    const drift=staleTarget(turn.frame,live,action)
    if(drift==='focus')return {reason:'focus'}
    const id=JSON.stringify([call.call_id,index])
    const previous=this.#receipts.get(id)
    if(previous)return {reason:'duplicate',requestId:previous}
    const requestId=++this.#sequence
    this.#receipts.set(id,requestId)
    this.#silence=this.#repair=undefined
    turn.job.steps++
    turn.inFlight=!passive.has(action.name)
    const fields={requestId,action:action.name}
    if(drift)turn.log('visual_advice',{...fields,reason:drift})
    turn.log('action_issued',fields)
    turn.log(action.name==='click'?'click_prepare':'dispatch',fields)
    const age=f=>Number.isFinite(f.time)?Math.max(0,Date.now()-(f.visualTime??f.time)):undefined
    const receipt={requestId,drift,before,preAgeMs:age(before),issuedAt:Date.now()}
    // Read a cached reference, never await a capture in the input path.
    const rememberCommit=()=>{
      const latest=turn.liveFrame
      if(latest && latest.time>=before.time && latest.foreground===before.foreground &&
          this.sameDisplay(before,latest))receipt.before=latest
      receipt.preAgeMs=age(receipt.before)
    }
    receipt.result=launch?turn.hooks.launch(action.target,turn.frame,()=>this.interrupted(turn)):
      turn.hooks.act(action,turn.frame,grounding,proposal,rememberCommit)
    return receipt
  }

  // Resource protection concerns an uninterrupted spell without usable work.
  // Time spent waiting for the human must not count against the next utterance.
  resetIdle(){this.#silence=this.#static=this.#repair=undefined}
  quiet(now=elapsed()){
    this.#silence??=now
    return now-this.#silence
  }
  repair(now=elapsed()){
    this.#repair??=now
    return now-this.#repair
  }
  observed(effect,now=elapsed()){
    if(effect==='changed'){this.#static=undefined;return 0}
    this.#static??=now
    return now-this.#static
  }
  // The actor may resolve a disputed observation. An answer with no new
  // evidence can still ask for help, but a reviewer cannot demand an action.
  finish({reviewed,actionTaken,explicit,hasEvidence,rejected,needsReview}){
    if(reviewed && explicit && actionTaken && hasEvidence && !rejected)return 'complete'
    if(!reviewed && !needsReview)return 'complete'
    return 'reflect'
  }
}
