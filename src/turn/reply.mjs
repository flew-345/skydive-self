import { errorFields } from '../provider-broker/qwen-protocol.mjs'
import { intent } from '../agent/command-intent.mjs'
import { requestsAction } from '../agent/task-progress.mjs'
import { parseToolRequest, decodeAction } from '../agent/tool-request.mjs'
import { consumeVoice } from './voice-routing.mjs'
import { handleCommand, bindActivity } from './activity.mjs'
import { logFollowup, consult } from './advice.mjs'
import { launchSequence } from './launch.mjs'
import { rememberFrame, look } from './visual-history.mjs'
import { finishReply } from './completion.mjs'
import { executeAction } from './execution.mjs'

// Interpret a model response, then bind exactly one actionable proposal to the active task.
export async function respond(turn, response) {
  const usage=response?.usage?.input_tokens_details??response?.usage?.input_token_details
  turn.log('response',{count:response?.output?.length||0,
    videoTokens:Number.isInteger(usage?.video_tokens)?usage.video_tokens:undefined,
    audioTokens:Number.isInteger(usage?.audio_tokens)?usage.audio_tokens:undefined,frameId:turn.frame?.frameId,latestId:turn.liveFrame?.frameId,
    decisionMs:turn.decisionStart?Math.round(performance.now()-turn.decisionStart):undefined})
  turn.decisionStart=null
  if (turn.manager && !turn.semantic && !turn.routed && !turn.steps && !turn.recovering) {
    turn.routed=true
    turn.phase='routing'
    // The final transcript may follow response.done. Never dispatch a
    // control utterance as a model-proposed desktop action.
    for(let i=0;i<30 && !turn.transcribed && turn.phase==='routing';i++)
      await new Promise(resolve=>setTimeout(resolve,50))
    if(turn.phase!=='routing') return
    const kind=intent(turn.goal)
    turn.log('intent',{intent:kind})
    if(kind!=='new')return handleCommand(turn, kind)
    if(!turn.goal && (turn.manager.current || turn.calls.size || response?.output?.some(i=>i.type==='function_call'))) {
      turn.control=true
      return turn.stopFor('transcript_missing','没有收到完整语音转写，未执行操作。请重说或查看进度。')
    }
    turn.phase='reply'
  }
  // An undecided PCM filter is never a desktop input barrier.
  if (turn.hearing)turn.log('speech_overlap')
  if (response?.status && response.status !== 'completed') {
    const error=response.status_details?.error
    turn.log('service_error',{reason:'incomplete',...errorFields(error),...turn.media.info(error)})
    return turn.stopFor('provider_incomplete','回复中断，操作已停止')
  }
  for (const item of response?.output ?? []) {
    if (item.type === 'function_call') turn.calls.set(item.call_id, item)
    if (item.type === 'message' && !turn.text) turn.text = item.content?.map(part => part.text).join('')
  }
  logFollowup(turn)
  if (!turn.calls.size) return handleNarration(turn)
  const calls = [...turn.calls.values()]
  const command = turn.job.authority.voiceCommand(turn,calls)
  if (command) return handleControl(turn, command, calls)
  if(calls.some(c=>typeof c.call_id!=='string'||!c.call_id||c.call_id.length>256||!['desktop_action','open_apps','open_app','look'].includes(c.name)))return turn.stopFor('tool_invalid','没有执行不明确的操作')
  turn.phase = 'acting'
  if (!turn.frame) {
    const frame = await turn.nextFrame()
    if (!frame || turn.phase === 'closed') return
    turn.frame = frame
  }
  turn.proposal=null
  return routeCalls(turn, calls)
}

async function handleNarration(turn) {
  turn.log('text_reply',{hasText:!!turn.text})
  if(turn.goal && !turn.steps && !turn.hasTask && !requestsAction(turn.goal) && !turn.task.rejected &&
     /^(?:任务|操作)?已?(?:完成|成功|完成了)[。！!]*$/.test(turn.text?.trim()))
    return turn.complete('我在听。','chat')
  if(turn.semantic&&turn.job.active){
    if(turn.holding&&!await turn.waitForSpeech(turn.speechWait.input))return
    if(turn.phase==='closed')return
    if(turn.pendingControl)return turn.applyControl()
    const message=turn.text?.trim()
    if(message){
      turn.hooks.caption?.(message)
      turn.dialogue('assistant','progress',message)
    }
    // Narration may accompany a changing screen. Silence has its own
    // wall-clock watchdog, unrelated to the number of successful actions.
    if(turn.job.authority.quiet()>=30000)
      return turn.askFor('no_action','我持续收到了说明，仍没有可执行的下一步。你希望接下来操作哪个对象？')
    turn.log('progress_continue')
    turn.send('conversation.item.create',{item:{type:'message',role:'user',content:[{type:'input_text',
      text:'刚才只有字幕，尚未派发动作。看最新画面继续。需要等待时用 wait，把要保留的事实写入 note。完成用 done，确实需要帮助时用 ask。'}]}})
    const fresh=await turn.nextFrame()
    if(!fresh||turn.phase==='closed'||turn.ownerEpoch!==turn.task.epoch)return
    if(fresh.foreground!==turn.frame?.foreground||fresh.id!==turn.frame?.id)
      return turn.askFor('focus','当前窗口已切换，你希望我在哪个窗口继续？')
    return turn.observe(fresh)
  }
  if (!turn.calls.size) return finishReply(turn, turn.text || '没有听清，请再说一次')
}

function handleControl(turn, command, calls) {
  if(!turn.pendingVoiceEdit)return handleCommand(turn, command)
  consumeVoice(turn, null,true)
  if(command==='status'||command==='resume'){
    const message=turn.manager.describe()
    if(command==='status')turn.hooks.notice?.(message)
    if(turn.edits.length&&!turn.speechBlocked)return turn.routeVoice()
    turn.output(calls[0],{ok:true,status:message,instruction:'已返回状态。请依据用户要求和当前画面判断是否还有待办。'})
    return turn.observe()
  }
  turn.pendingControl=command
  turn.pauseReason='stop'
  return turn.applyControl()
}

async function routeCalls(turn, calls) {
  const requests = calls.map(parseToolRequest)
  if(turn.semantic){
    const route=bindActivity(turn, requests,calls)
    if(route!==true)return route
  }
  if(turn.candidateDelivered && !requests.some(r=>r.correction))turn.pendingCorrection=''
  const corrections=requests.map(r=>r.correction).filter(Boolean)
  if(corrections.length && (corrections.length!==1 || !turn.pendingCorrection ||
     corrections[0]!==turn.pendingCorrection))
    return turn.correct(calls,'未匹配用户纠正，请继续原目标，不要自行添加要求。','tool_format')
  if(corrections.length){
    turn.pendingCorrection=''
    turn.edits.push({order:++turn.sequence,text:'用户纠正：'+corrections[0]})
    turn.pendingControl='supplement'
    turn.log('correction_adopted',{count:corrections.length})
    if(turn.holding && !await turn.waitForSpeech(turn.speechWait.quick))return
    if(turn.phase==='closed')return
    return turn.applyControl()
  }
  if(requests.some(r=>r.launch || !['ask','done'].includes(r.args?.action))){
    turn.hasTask=true
    turn.manager?.save(turn,'running')
  }
  if(turn.semantic && turn.job.active && requests.length===1){
    const {note,think}=requests[0]
    if(note){turn.task.work.writeNote(note);turn.log('work_note')}
    if(turn.hooks.planner&&think&&!['consult','done','ask'].includes(requests[0].args?.action))void turn.discussions.ask(turn,think,true)
  }
  if (requests.every(r => r.launch)) return launchSequence(turn, requests)
  if (requests.length > 1) {
    if(!turn.semantic)return turn.correct(calls,'请先执行第一步，收到新画面后再决定下一步。','multiple_actions')
    // A batch based on one old frame does not authorize replay of a stale tail.
    // Acknowledge each unused call to avoid another round just to split it.
    for(const {call} of requests.slice(1))turn.output(call,{ok:false,deferred:true,reason:'尚未派发。根据首个操作后的画面重新决定。'})
    turn.log('batch_deferred',{count:requests.length-1})
    calls=[requests[0].call]
    if(requests[0].launch)return launchSequence(turn, [requests[0]])
  }
  return handleRequest(turn, calls, requests[0])
}

function handleRequest(turn, calls, {call, args}) {
  if (!['desktop_action','look'].includes(call.name)) return turn.correct(calls, '请使用 open_apps，targets 填应用名称数组，不能传路径、命令或网址。','launch_format')
  if(turn.historyEnabled && typeof args?.rememberFrame==='boolean'){
    rememberFrame(turn, args.rememberFrame)
    delete args.rememberFrame
  }
  if(typeof args?.progress==='string')turn.task.work.claim(args.progress,'progress')
  if(Array.isArray(args?.openGoals)){
    turn.task.work.setOpen(args.openGoals)
    delete args.openGoals
  }
  if(args && typeof args==='object')delete args.progress
  if(args?.action==='inspect' && turn.semantic)return look(turn, call,args)
  if (turn.hooks.planner && args?.action === 'consult') return consult(turn, calls, call, args)
  return executeAction(turn, calls, call, decodeAction(args))
}
