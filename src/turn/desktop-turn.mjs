import { TurnEvidence } from '../vision/turn-evidence.mjs'
import { Discussions } from '../agent/discussions.mjs'
import { VoiceContext } from '../provider-broker/voice-context.mjs'
import { TranscriptTrace } from '../agent/transcription.mjs'
import { TaskSession } from '../agent/task-state.mjs'
import { WebSocket } from 'ws'
import { sessionFor } from '../provider-broker/realtime-tools.mjs'
import { Desktop } from '../provider-broker/deepseek-desktop.mjs'
import { TurnChannels } from '../provider-broker/turn-channels.mjs'
import { qwenEndpoint } from '../provider-broker/qwen-protocol.mjs'
import { atCapacity } from '../provider-broker/rotation.mjs'
import { MODEL_PLUS as LEGACY_MODEL, MODEL_FLASH as PREFERRED_MODEL } from '../agent/model-config.mjs'
import { checkSpeech, routeVoice, speechContext, speechTroubled, applyControl, waitForSpeech } from './voice-routing.mjs'
import { recallGoal, restore } from './activity.mjs'
import { clearOutage, transportLost, openSocket, timeout, setTurnDetection } from './transport.mjs'
import { cancelAdvice, advise } from './advice.mjs'
import { correct, nextFrame } from './recovery.mjs'
import { freshView, rebuild, resolveTask } from './review.mjs'
import { alignPast, frameRef, recentPair, attachContext } from './visual-history.mjs'
import { audio, image, finish, observe, output } from './observation.mjs'
import { askFor, askUser, finishTask } from './completion.mjs'
import { send } from './messaging.mjs'
import { receive } from './session-events.mjs'

// Transcript clients still wait on their probe. Desktop PCM routing is
// asynchronous except when retiring the owner of an unfinished utterance.
const SPEECH_WAIT = { quick: 1500, click: 2500, input: 4500 }

// One owner for a live turn. The durable task belongs to TaskSession.
// Flow modules read the current owner after awaits, not a stale copy of the turn.
export class DesktopTurn {
  constructor(key, hooks, Socket = WebSocket, options = {}) {
    this.hooks = hooks
    this.manager = options.manager
    this.semantic=!!(options.manager && options.localEndpoint)
    this.startDraft()
    this.startedAt=Date.now()
    this.phase='connecting'
    this.pending=[]
    this.corrections = 0
    this.sequence = 0
    this.speechWait = { ...SPEECH_WAIT, ...(options.speechWait || {}) }
    this.pendingCorrection = ''
    this.candidateDelivered=false
    this.model = options.model || (options.workspaceId ? PREFERRED_MODEL : LEGACY_MODEL)
    this.endpoint = options.endpoint || qwenEndpoint({ model: this.model, workspaceId: options.workspaceId, region: options.region })
    // The desktop gate owns the end of the utterance. Keep streaming audio
    // and frames, but never let a server-side pause split the first command.
    this.localEndpoint=!!options.localEndpoint
    this.channels = new TurnChannels(new Desktop(key,options.workspaceId,options.request))
    this.autoVad = !options.manual && !this.localEndpoint
    this.vadEnabled = this.autoVad
    this.sessionChange = null
    this.pendingImage = null
    this.goalDraft=''
    this.connect = () => openSocket(this, key, Socket)
    this.connect()
  }
  startDraft(){
    this.channels?.reset()
    this.asr=new TranscriptTrace()
    this.audioItem=null
    this.visual = new TurnEvidence()
    this.cleanResult=false
    this.identifying=false
    this.unrecorded=null
    this.routing=new Map()
    this.editAudio=this.speechEntry=null
    this.job=new TaskSession()
    this.job.task.semantic=this.semantic
    this.goalRetry=false
    this.voiceMemory?.clear()
    this.voiceMemory=new VoiceContext()
    this.discussions=new Discussions()
    this.pendingDiscussion=null
    this.followup=null
    this.waiting=this.semantic && this.manager.current?.status==='ask'?this.manager.current:null
    this.sentQuestion=false
    this.revisionVoice=null
    this.pendingVoiceEdit=false
    this.ownerEpoch=this.job.bind()
    this.hasTask=false
    this.edits=[]
  }
  // Legacy diagnostic consumers read turn.desktop.voice.
  get desktop() { return this.channels }
  get jobId(){return this.job.id}
  get goal(){return this.job.goal}
  get steps(){return this.job.steps}
  get task(){return this.job.task}
  get trail(){return this.job.trail}
  round=1
  dialogue(role,kind,text,meta={}){
    if(text)this.hooks.dialogue?.({role,kind,text,job:this.jobId,step:this.steps,round:this.round,...meta})
  }
  log(event,extra={}) {
    if(this.followup && ['click_prepare','dispatch','observed','action_failed','click_aborted','correction','waiting_answer','result','goal_observed'].includes(event))
      extra={...extra,discussion:this.followup}
    this.hooks.log?.(event,{job:this.jobId,revision:this.task.work.revision,epoch:this.ownerEpoch,phase:this.phase,step:this.steps,commits:this.turnCount,
      hasGoal:!!this.goal,ms:Date.now()-this.startedAt,...extra})
  }
  get working() {
    return !['closed','ready'].includes(this.phase) &&
      (!!this.steps || this.recovering || (this.localEndpoint && this.finished) || ['reply','routing','acting','checking','capturing','committing'].includes(this.phase))
  }
  get speechBlocked(){
    if(!this.hearing)return false
    if(!this.semantic || !this.edits.length || !this.routing.size ||
       !this.edits.every(e=>e.marker?.probeId))return true
    const last=Math.max(...this.edits.map(e=>e.order))
    return [...this.routing.values()].some(p=>p.order<=last || !p.marker?.probeId)
  }
  adoptSpeech({segments,probes}){
    if(this.speechEntry)this.speechEntry.segments=segments
    for(const {check,marker} of probes)this.checkSpeech(check,marker)
  }
  get hearing(){return !!(this.check || this.earlierChecks?.size)}
  get holding(){return !this.semantic && this.hearing}
  get speechHeld(){return this.holding && (this.check?.awaitingEdit || [...(this.earlierChecks??[])].some(p=>p.awaitingEdit))}
  get mayRetryEdit(){
    return this.pendingVoiceEdit && this.speechEntry?.state==='pending' && this.editAudio?.length>0 &&
      !this.editRetried && Date.now()<this.editDeadline && !this.partialReply && !this.calls?.size &&
      !this.text && !this.control && !this.pendingControl && !this.inFlight && !this.job.uncertain &&
      this.ownerEpoch===this.task.epoch && this.job.contextMemory.active && this.turnCount<=1 &&
      (this.phase==='committing'||(this.phase==='reply'&&this.awaitingReply))
  }
  sessionOptions(vad){
    return sessionFor(vad,this.historyEnabled,!!this.hooks.visualNote,!!this.hooks.compareHistory,this.semantic && this.model===PREFERRED_MODEL)
  }
  get historyEnabled(){
    return this.semantic && this.model===PREFERRED_MODEL && typeof this.hooks.recall==='function'
  }

  // Speech and lifecycle
  checkSpeech(check, marker) { return checkSpeech(this, check, marker) }
  routeVoice() { return routeVoice(this) }
  speechContext() { return speechContext(this) }
  speechTroubled() { return speechTroubled(this) }
  restore(job, voice, original) { return restore(this, job, voice, original) }
  applyControl() { return applyControl(this) }
  waitForSpeech(limitMs) { return waitForSpeech(this, limitMs) }
  transportLost(message, cause) { return transportLost(this, message, cause) }
  timeout(ms) { return timeout(this, ms) }
  setTurnDetection(enabled) { return setTurnDetection(this, enabled) }
  advise(stage, frame, claim) { return advise(this, stage, frame, claim) }

  // Model requests and observation
  audio(bytes) { return audio(this, bytes) }
  image(frame) { return image(this, frame) }
  finish() { return finish(this) }
  send(type, data, bytes, source) { return send(this, type, data, bytes, source) }
  receive(raw, local) { return receive(this, raw, local) }
  observe(frame, past, historyAudio) { return observe(this, frame, past, historyAudio) }
  nextFrame(before, action, budget) { return nextFrame(this, before, action, budget) }
  output(call, result) { return output(this, call, result) }

  // Scoped evidence and review
  alignPast(past, frame) { return alignPast(this, past, frame) }
  frameRef(frame) { return frameRef(this, frame) }
  recentPair(latest) { return recentPair(this, latest) }
  attachContext(outcome, before, next, action, drift, effect, local) { return attachContext(this, outcome, before, next, action, drift, effect, local) }
  freshView(kind, current, reference, clip) { return freshView(this, kind, current, reference, clip) }
  rebuild(fresh) { return rebuild(this, fresh) }
  finishTask(message, call, evidence) { return finishTask(this, message, call, evidence) }
  resolveTask(calls, claim, reason, message) { return resolveTask(this, calls, claim, reason, message) }
  askFor(cause, question, calls) { return askFor(this, cause, question, calls) }
  askUser(question, calls, cause) { return askUser(this, question, calls, cause) }
  correct(calls, reason, code, detail) { return correct(this, calls, reason, code, detail) }

  closeProbes() {
    this.check?.close()
    for(const check of this.earlierChecks??[])check.close()
    this.earlierChecks?.clear()
    this.check=null
  }

  // Only at the end of an utterance, never on a transport rotation. A ready
  // connection can idle for ten minutes: do not hold its last full screens.
  releaseObservation() {
    this.channels.stop()
    this.visual.clear()
    this.media.reset()
    this.pending = []
    this.pendingImage = null
    this.liveFrame = null
    this.frame = null
    this.proposal = null
    this.calls = null
    this.pendingCorrection = ''
    this.candidateDelivered = false
  }

  async complete(message, status='complete') {
    if (this.phase === 'closed') return
    if(status==='ask' && this.job.direct && !this.goal){
      await recallGoal(this)
      if(this.phase==='closed'||this.ownerEpoch!==this.task.epoch)return
    }
    if (this.autoVad && !this.vadEnabled) {
      try { await this.setTurnDetection(true) } catch { return this.stopFor('vad','实时对话模式切换失败，请重新开启对话') }
      if (this.phase === 'closed') return
    }
    clearTimeout(this.timer)
    if(this.hearing){
      let windowMs=this.speechWait.quick
      if(this.semantic){
        // The answer may already be arriving as the actor asks a question.
        // Reuse existing probe deadlines. No new probe, delay on ordinary
        // actions, extension by new chatter, or dispatch on an obsolete job.
        const now=Date.now()
        for(const p of [this.check,...(this.earlierChecks??[])]){
          if(Number.isFinite(p?.deadlineAt))windowMs=Math.max(windowMs,p.deadlineAt-now)
        }
        this.log('speech_pending_at_end',{status,ms:windowMs})
      }
      if(!await this.waitForSpeech(windowMs))return
    }
    // Never let a late ambient probe control a finished turn.
    this.closeProbes()
    this.voiceMemory.clear()
    this.manager?.save(this,status)
    cancelAdvice(this)
    if(!this.semantic && this.steps && ['complete','unverified','stalled'].includes(status))
      void this.advise('reflect',this.frame,status==='complete'?message:'未确认最终结果')
    if(status==='complete')this.task.work.setOpen([])
    this.releaseObservation()
    clearOutage(this)
    this.phase = 'ready'
    if (this.manager) {
      this.timer=setTimeout(()=>this.end(),600000)
      this.timer.unref?.()
    }
    this.report(status)
    this.dialogue('assistant',status,message,this.followup?{discussion:this.followup}:{})
    this.hooks.complete(message)
  }
  resume() {
    if (this.phase !== 'ready') throw Error('Previous speech is still active')
    clearTimeout(this.timer)
    cancelAdvice(this)
    this.round++
    this.startDraft()
    this.control=this.routed=this.inFlight=this.recovering=false
    this.startedAt=Date.now()
    this.corrections = 0
    this.transcribed = this.finished = false
    this.goalDraft = ''
    this.liveFrame=null
    this.pending = []
    this.pendingImage = null
    this.pendingCorrection = ''
    this.candidateDelivered=false
    if (atCapacity(this)) this.connect()
    else {
      this.phase = 'listening'
      this.timeout(65000)
    }
  }
  report(status) {
    this.log('result',{status,uncertain:!!this.inFlight})
    this.hooks.report?.({status,steps:this.steps,reviews:this.task.reviewCount,
      launches:this.task.launches.length,stalled:this.task.stalled,idle:this.task.idle,
      pending:status==='complete'?0:this.task.remaining(this.goal || this.goalDraft).length})
  }
  stopFor(cause,message){
    if(this.pendingVoiceEdit && !this.control && message)
      message+=' 刚才的补充还未确认，请重述。'
    return this.end(message,false,cause)
  }
  end(message,handoff=false,cause) {
    if (this.phase === 'closed') return
    clearInterval(this.heartbeat)
    clearOutage(this)
    const inReview=!!this.planControl
    cancelAdvice(this)
    this.voiceMemory.clear()
    const wasReady = this.phase === 'ready'
    if (!handoff && !wasReady && !this.control) this.manager?.save(this,'paused')
    if(!wasReady && !this.control && !this.pendingControl && this.steps && message &&
       /超时|连接|回复中断|异常|任务进度|千问返回/.test(message))
      void this.advise('reflect',this.frame,'执行意外停止，最后动作可能未确认。')
    const reason=handoff?'revision':this.control?'control':!message?'interrupted':
      ['focus','launch_focus','focus_changed','driver_focus','panel_focus','capture_focus'].includes(cause)?'focus':
      ['connection_lost','provider_error','provider_http','provider_payload','provider_incomplete','reconnect_failed','parameter','arrears','auth'].includes(cause)?'provider':
      ['timeout','quota','vad'].includes(cause)?cause:'paused'
    this.log('end',{reason,cause:cause||reason,uncertain:!!this.inFlight,holding:this.holding,
      pending:this.task.remaining(this.goal).length,reviews:this.task.reviewCount,wasReady,
      stalled:this.task.stalled,idle:this.task.idle,inReview,observation:this.task.work.observation})
    if(this.control) this.report('control')
    if (!handoff && !wasReady && !this.control) this.report(reason)
    this.phase = 'closed'
    this.releaseObservation()
    this.edits=[]
    this.routing.clear()
    if(this.speechEntry){
      this.job.contextMemory.gap(this.speechEntry)
      this.log('voice_gap',{speechId:this.speechEntry.id})
    }
    this.revisionVoice=this.editAudio=this.speechEntry=null
    this.closeProbes()
    clearTimeout(this.timer)
    if (this.sessionChange) {
      const change = this.sessionChange
      this.sessionChange = null
      clearTimeout(change.timer)
      change.reject(Error('closed'))
    }
    this.socket.terminate()
    if(!wasReady)this.dialogue('assistant',this.control?'control':'stop',message)
    this.hooks.stop(message, wasReady, handoff)
  }
}
