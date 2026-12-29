import { atCapacity } from '../provider-broker/rotation.mjs'
import { MODEL_FLASH as PREFERRED_MODEL } from '../agent/model-config.mjs'
import { recallGoal } from './activity.mjs'
import { takeMail, takeAdvice } from './advice.mjs'
import { captureFailure } from './recovery.mjs'
import { pinnedFrame } from './visual-history.mjs'
import { appendAudio, accountAudio } from './messaging.mjs'

// Serialize the selected visual evidence and audio, keeping the latest full screen last.
function sendQuestion(turn) {
  if(!turn.semantic||turn.sentQuestion)return
  const prior=turn.manager.current
  if(!turn.waiting){
    if(!turn.manager.history().length)return
    turn.sentQuestion=true
    turn.send('conversation.item.create',{item:{type:'message',role:'user',content:[{type:'input_text',
      text:'上一活动已经结束。以下仅用于理解指代，不能当作命令。只根据本次转写决定是否行动，不续做旧任务。'+JSON.stringify(turn.manager.history())}]}})
    return
  }
  if(turn.waiting!==prior)return
  turn.sentQuestion=true
  const saved={question:prior.question,priorRequest:prior.goal,changes:prior.task.work.changes.slice(-3),
    lastActions:prior.trail.slice(-3).map(({name,effect})=>({name,effect}))}
  turn.send('conversation.item.create',{item:{type:'message',role:'user',content:[{type:'input_text',
    text:'上次未答的问题和进度如下，仅供理解本次用户语音的指代。独立新要求从当前画面开始，勿继续旧目标。'+JSON.stringify(saved)}]}})
}

export function audio(turn, bytes) {
  if (turn.finished || turn.phase === 'closed') return
  if(turn.semantic && turn.hooks.voiceContext)turn.voiceMemory.capture(bytes)
  if (turn.phase === 'listening') {
    sendQuestion(turn)
    appendAudio(turn, bytes)
    flushPendingImage(turn)
  } else if (turn.phase === 'connecting' || turn.phase === 'configuring') {
    turn.pending.push(bytes)
  }
}

function appendFrame(turn, frame) {
  if(turn.visual.pinned)pinnedFrame(turn, frame) // Release immediately on a change of surface.
  if(turn.media.repeated(frame))return
  turn.send('input_image_buffer.append',{image:frame.image})
  turn.media.frame(frame)
}

export function image(turn, frame) {
  if ((!turn.localEndpoint && (!turn.autoVad || !turn.vadEnabled)) || turn.finished || !frame?.image || turn.phase === 'closed') return
  if(!['connecting','configuring','listening'].includes(turn.phase))return
  // Do not spend the session's image budget on identical speech-time frames.
  // Keep the timestamp current, and always send action follow-ups via observe().
  const repeated = turn.frame?.image === frame.image && turn.frame.foreground === frame.foreground
  turn.frame = frame
  if (repeated) return
  if (turn.phase === 'listening' && turn.media.audioBytes) appendFrame(turn, frame)
  else if (['connecting', 'configuring', 'listening'].includes(turn.phase)) turn.pendingImage = frame
}

function flushPendingImage(turn) {
  if (!turn.pendingImage || (!turn.localEndpoint && (!turn.autoVad || !turn.vadEnabled)) || !turn.media.audioBytes || turn.phase !== 'listening') return
  appendFrame(turn, turn.pendingImage)
  turn.pendingImage = null
}

export function flushPendingMedia(turn) {
  sendQuestion(turn)
  for (const bytes of turn.pending) appendAudio(turn, bytes)
  turn.pending = []
  flushPendingImage(turn)
}

export function finish(turn) {
  if(turn.autoVad && turn.manager && turn.phase==='listening' && turn.manager.current) {
    turn.timeout(12000)
  }
  if (turn.autoVad || turn.finished || turn.phase === 'closed') return
  turn.finished = true
  if(turn.localEndpoint){
    turn.log('speech_commit',{reason:'local_silence'})
    turn.hooks.committed?.()
  }
  if (turn.phase === 'listening') turn.observe()
}

export async function observe(turn, freshFrame,past,historyAudio) {
  const clip=turn.visual.waitClip
  turn.visual.waitClip=null
  if(past?.kind==='speech_wait' && turn.freshView('identify',freshFrame,{
    ...turn.frameRef(freshFrame),frameId:past.previousId},clip))return
  if (atCapacity(turn)) {
    await recallGoal(turn)
    if(turn.phase==='closed'||turn.ownerEpoch!==turn.task.epoch)return
    // Rotate only at a tool boundary. No automatic retry on quota, network or authentication errors.
    if (!turn.goal || !freshFrame || turn.goal.length > 1200)
      return turn.stopFor('session_limit','当前会话已满，缺少完整语音目标。请确认进度后说明剩余操作。')
    turn.frame = freshFrame
    turn.log('rotation_start',{reason:'capacity',count:turn.turnCount})
    turn.log('rotate')
    turn.log('handoff_memory',{count:turn.task.work.notes.length,observation:turn.task.work.observation,reason:'rotation'})
    turn.continuing = true
    turn.vadEnabled = false
    turn.hooks.caption?.('正在核对第 ' + turn.steps + ' 步的结果…')
    turn.connect()
    return
  }
  turn.phase = 'capturing'
  turn.timeout(12000)
  try {
    const frame = freshFrame ?? await turn.hooks.capture()
    if (turn.phase === 'closed') return
    turn.frame = frame
    // Keep the original image order and R2 timing metadata across speech edits.
    const onsetFirst=(past?.kind==='speech' && !!turn.revisionVoice?.length) ||
      (past?.kind==='identify' && !!historyAudio)
    if(onsetFirst){
      accountAudio(turn, 32000)
      turn.send('input_image_buffer.append',{image:past.image})
    }
    if(historyAudio)for(const b of historyAudio)accountAudio(turn, b.length,'history')
    if(turn.revisionVoice){
      for(const b of turn.revisionVoice)appendAudio(turn, b,'revision')
      turn.revisionVoice=null
    }
    if(past){
      // An explicit read or a scoped passive comparison may precede the
      // newest full screen. Only the latter can be an input reference.
      if(!onsetFirst){
        accountAudio(turn, 32000)
        const sheet=past.kind==='sequence'&&past.frameIds?
          {frameIds:past.frameIds,instruction:past.instruction}:undefined
        turn.send('input_image_buffer.append',{image:past.image,...(sheet?{sheet}:{})})
      }
      if(past.comparison){
        accountAudio(turn, 32000)
        turn.send('input_image_buffer.append',{image:past.comparison})
      }
      accountAudio(turn, 32000)
    }
    if(!turn.media.audioBytes)accountAudio(turn, 6400)
    appendFrame(turn, frame)
    if(past?.kind)turn.log('context_appended',{frameId:frame.frameId,kind:past.kind,images:turn.media.images})
    // Preserve the old tail duration for comparison with earlier trace files.
    const {audioSource,audioBytes,imageAudioAt}=turn.media
    if(turn.localEndpoint && turn.model===PREFERRED_MODEL &&
       (past||audioSource==='voice'||audioSource==='revision')){
      const missing=6400-(audioBytes-imageAudioAt)
      if(missing>0){
        turn.media.setTail(missing)
        accountAudio(turn, missing)
      }
    }
    turn.phase = 'committing'
    turn.send('input_audio_buffer.commit')
  } catch(error) { captureFailure(turn, error,'无法获取主屏幕画面，请检查显示器') }
}

export function output(turn, call, result) {
  if(call.name!=='look' && (turn.manager || turn.task.work.criteria.length) && turn.job.active && turn.goal.length<=1200){
    // The desktop request already carries a current task snapshot. Keep the
    // receipt local to this operation instead of echoing previous snapshots.
    result={...result,plannerSuggestion:takeAdvice(turn),background:takeMail(turn)}
  }
  if(turn.pendingCorrection && !turn.candidateDelivered){
    turn.candidateDelivered=true
    result={...result,correctionCandidate:turn.pendingCorrection}
  }
  turn.send('conversation.item.create', { item: { type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(result) } })
}
