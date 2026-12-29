import { consumeVoice } from './voice-routing.mjs'
import { retry } from './recovery.mjs'

// Bind a reply to the correct original task, clarification or amendment before dispatch.
export async function recallGoal(turn) {
  if(turn.goal||!turn.job.direct||!turn.hooks.voiceContext)return
  const job=turn.job,epoch=turn.ownerEpoch
  const text=await turn.voiceMemory.recall({...turn.hooks.voiceContext,endpoint:turn.endpoint})
  if(!text||turn.phase==='closed'||job!==turn.job||job.task.epoch!==epoch||turn.goal)return
  job.goal=text
  turn.log('voice_recall')
  turn.dialogue('assistant','voice_summary',text)
}

export function restore(turn, m,voice,original) {
  if(original)turn.voiceMemory=original
  turn.revisionVoice=voice?.length?voice:null
  turn.pendingVoiceEdit=!!turn.revisionVoice
  if(!turn.manager?.canAttach(m,m?.task.epoch))throw Error('Inactive task')
  turn.job=m
  turn.ownerEpoch=m.bind()
  if(turn.pendingVoiceEdit){
    turn.editAudio=turn.revisionVoice
    turn.speechEntry=m.contextMemory.start([{voice}])
    turn.editDeadline=Date.now()+45000
    turn.editRetried=false
    turn.log('voice_delivery',{speechId:turn.speechEntry?.id,audioMs:voice.length*100})
  }
  turn.hasTask=true
  turn.task.work.inputFocus=''
  turn.goalDraft=m.goal
  turn.frame=m.anchor
  turn.transcribed=true
  turn.control=false
  turn.task.replans=0
  turn.task.warned=false
  turn.task.stalled=turn.task.idle=0
  turn.task.reviewedAt=-1
  turn.routed=true
  turn.pending=[]
  turn.pendingImage=null
  turn.pendingCorrection=''
  turn.continuing=true
  turn.recovering=true
  turn.vadEnabled=false
  turn.log('restore')
}

export function handleCommand(turn, kind) {
  turn.control=true
  if(kind==='cancel') { turn.manager.clear(); return turn.stopFor('user_cancel','已取消任务。') }
  if(kind==='status') return turn.stopFor('status',turn.manager.describe())
  if(kind==='pause') return turn.stopFor('user_pause',turn.manager.current?'任务已暂停，说“继续刚才的任务”可核对进度。':'没有正在执行的任务。')
  const reason=turn.manager.resumeBlock()
  if(reason) return turn.stopFor('resume_blocked',reason)
  turn.restore(turn.manager.current)
  turn.hooks.caption?.('正在恢复任务，先核对当前窗口…')
  turn.connect()
  return
}
// Only an active utterance can start or adopt an activity. A socket is just transport.

export function bindActivity(turn, requests,calls) {
  if(turn.pendingVoiceEdit){
    // The current actor heard the complete edit. An omitted summary is
    // not a request to pause or ask, and never grants a new permission.
    // task_control has priority above this path. Do not promote captions.
    const answer=requests[0].answer
    if(answer){
      turn.job.revise([answer])
      const w=turn.task.work
      w.spokenEditAt=w.observation
      // The onset belongs to this exact utterance, even across its own revision.
      if(turn.visual.pendingSpeechView?.revision===w.revision-1)turn.visual.pendingSpeechView.revision=w.revision
      turn.log('task_revision',{count:1,revision:w.revision,strategy:'deepseek'})
      turn.dialogue('assistant','revision_summary',answer)
      turn.log('revision_understood',{strategy:'deepseek'})
    }else{
      turn.log('revision_unsummarized',{action:requests[0].args?.action==='wait'?'wait':'other'})
    }
    consumeVoice(turn, answer,false,requests[0].args?.action==='wait')
    if(turn.edits.length && !turn.speechBlocked)return turn.routeVoice()
  }
  const request=requests[0]
  const spoken=turn.job.contextMemory.spoken()[0]
  const current=spoken && spoken.length<=1200?spoken:undefined
  if(turn.job.direct && !turn.goal && (current||request.goal)){
    turn.job.goal=current||request.goal
    turn.voiceMemory.clear()
    turn.dialogue('assistant','goal',turn.goal)
  }
  if(!turn.job.active){
    const {answer}=request
    // The actor chooses whether to act and whether this is an answer.
    // Never let its paraphrase become the source of a fresh voice goal.
    const waiting=turn.waiting && turn.waiting===turn.manager.current && turn.waiting.status==='ask'
    const start=request.launch || (request.args?.action && request.args.action!=='done')
    const goal=current ? (start?current:'') : request.goal
    if(answer && waiting && (current||!goal)){
      const saved=turn.waiting
      if(saved.uncertain)return turn.askFor('previous_uncertain','上一步可能已经执行。你看到的实际结果是什么？',calls)
      if(!turn.frame || saved.anchor?.foreground!==turn.frame.foreground || saved.anchor?.id!==turn.frame.id)
        return turn.askFor('focus','当前窗口已经变化。请切回原窗口后再告诉我你的选择。',calls)
      turn.voiceMemory.clear()
      saved.contextMemory.hear(spoken)
      turn.job=saved
      turn.ownerEpoch=saved.bind()
      saved.answer(answer)
      turn.hasTask=true
      turn.recovering=true
      turn.waiting=null
      turn.log('answer_applied')
      turn.dialogue('assistant','answer_summary',answer)
    }else if(goal && (!turn.manager.current?.uncertain || request.goal)){
      turn.voiceMemory.clear()
      turn.job.goal=goal
      turn.hasTask=true
      turn.manager.save(turn,'running')
      turn.log('goal_set',{strategy:current?'speech':'deepseek',goalChars:goal.length,
        matched:request.goal?goal===request.goal:undefined})
      turn.dialogue('assistant','goal',goal)
    }else if(answer){
      // An orphan answer is neither permission to act nor a reason to discard a new utterance.
      if(turn.goalRetry)return turn.askFor('wrong_context','你想让我现在具体做什么？',calls)
      turn.goalRetry=true
      turn.log('reconcile_request')
      for(const c of calls)turn.output(c,{ok:false,reason:'没有待回答的问题，刚才未派发。核对本轮转写，明确新要求请用下一步工具调用，闲聊直接回复。不要沿用旧任务。'})
      return retry(turn)
    }else if(turn.job.authority.canBegin(turn,requests[0])){
      turn.job.direct=true
      turn.hasTask=true
      turn.manager.save(turn,'running')
      turn.log('direct_action')
    }else if(requests[0].args?.action==='ask'){
      return turn.askUser(requests[0].args.text,calls)
    }else if(requests[0].args?.action==='done'){
      return turn.complete('我在听。','chat')
    }else if(!turn.goalRetry){
      turn.goalRetry=true
      for(const c of calls)turn.output(c,{ok:false,reason:'未派发。核对本轮转写，答复待答问题用 answer，没听清就 ask。'})
      return retry(turn)
    }else return turn.askFor('missing_goal','我没听清要处理哪个对象。你想让我做什么？',calls)
    if(turn.pendingControl && !turn.holding)return turn.applyControl()
  }
  return true
}
