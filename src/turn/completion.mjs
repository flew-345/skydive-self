import { requestsAction } from '../agent/task-progress.mjs'
import { screenEffect } from '../agent/screen-effect.mjs'
import { SESSION_TURNS } from '../provider-broker/rotation.mjs'
import { assessCompletion } from '../agent/completion.mjs'
import { retry } from './recovery.mjs'

// Task completion and clarification. The assessment is independent of rendering, speech and transport.
export function askFor(turn, cause,question,calls=[]) {return turn.askUser(question,calls,cause)}

export function askUser(turn, question,calls=[],cause='model_ask') {
  const text=(typeof question==='string'&&question.trim())||'请告诉我，你想让我操作哪个对象？'
  for(const call of calls)turn.output(call,{ok:false,waitingForAnswer:true})
  turn.job.question=text.slice(0,480)
  turn.log('waiting_answer',{cause,pending:turn.task.remaining(turn.goal).length,uncertain:!!turn.inFlight})
  return turn.complete(text,'ask')
}

export async function finishTask(turn, message, call, evidence) {
  const t=turn.task
  if(!turn.job.active)return turn.complete(/^(?:任务|操作)?已?(?:完成|成功|完成了)[。！!]*$/.test(message.trim())?'我在听。':message,'chat')
  if(turn.pendingVoiceEdit)return turn.askFor('voice_unclear','刚才的修改我还没听清。你希望改哪一部分？',call?[call]:[])
  const claim=(evidence||message||'').trim()
  if(!call && /[?？]\s*$/.test(claim))return turn.askUser(claim)
  const assessment = assessCompletion(t, {
    goal:turn.goal, claim, evidence, explicit:!!call,
    identifying:turn.identifying, cleanResult:turn.cleanResult
  })
  const {bare, duplicate, justEdited, actionTaken, check} = assessment
  turn.log('finish_check', check)
  if(!bare){
    t.work.claim(claim)
    if(turn.semantic)turn.dialogue('assistant','completion_claim',claim)
  }
  const decision = turn.job.authority.finish(assessment.decision)
  turn.log('completion_decision',{strategy:decision, uncertain:check.uncertain})
  if(justEdited&&actionTaken&&decision!=='complete')
    return turn.resolveTask(call?[call]:[],claim,'revision',message)
  if(decision==='complete'){
    if (duplicate) {
      turn.log('review_unresolved',{reason:'same_evidence',observation:t.work.observation})
      if(call)turn.output(call,{ok:true,unverified:true})
      return turn.complete('已尝试操作，但没能从画面核实结果。','unverified')
    }
    if(call)turn.output(call,{ok:true})
    return turn.complete(message)
  }
  return turn.resolveTask(call?[call]:[], claim, assessment.reason)
}

export async function finishReply(turn, message, call, evidence='') {
  if(turn.holding && !await turn.waitForSpeech(turn.speechWait.quick))return
  turn.phase = 'checking'
  if(turn.pendingCorrection && !turn.candidateDelivered && turn.manager && turn.goal){
    const context={correctionCandidate:turn.pendingCorrection,originalGoal:turn.goal,work:turn.task.work.view()}
    turn.candidateDelivered=true
    const instruction='这段语音尚未分类。请结合上下文判断是否与当前要求有关，按有效要求继续。'
    if(call)turn.output(call,{...context,instruction})
    else turn.send('conversation.item.create',{item:{type:'message',role:'user',content:[{type:'input_text',text:instruction+JSON.stringify(context)}]}})
    const fresh=await turn.nextFrame()
    if(fresh && turn.phase!=='closed'){
      if(turn.frame && (turn.frame.id!==fresh.id || turn.frame.foreground!==fresh.foreground))
        return turn.stopFor('focus','插话期间窗口已变化，请核对当前画面。')
      return turn.observe(fresh)
    }
    return
  }
  if(turn.semantic)return turn.finishTask(message,call,evidence)
  const goal = turn.goal || turn.goalDraft
  const {issue,total,remaining,supported,reviewed,launchGap}=turn.task.assessFinish(goal,evidence)
  turn.log('finish_check',{pending:remaining.length,hasText:supported})
  if(supported)turn.task.work.claim(evidence)
  const canObserve=!turn.autoVad || turn.turnCount<SESSION_TURNS || (goal && goal.length<=1200)
  if(canObserve && issue && !reviewed && total>0 && !turn.task.rejected &&
     (turn.manager || total>1 || launchGap || remaining.length)){
    turn.task.beginReview(total,evidence)
    turn.log('review',{reviews:turn.task.reviewCount,pending:remaining.length})
    turn.hooks.caption?.('正在核对最终结果和剩余步骤…')
    const fresh=await turn.nextFrame()
    if (!fresh || turn.phase==='closed') return
    if (fresh.foreground!==turn.frame.foreground || fresh.id!==turn.frame.id)
      return turn.stopFor('focus','核对时窗口已变化，已暂停。')
    if (turn.task.last?.effect==='unchanged' && screenEffect(turn.frame,fresh,turn.task.point)==='changed')
      turn.task.record({name:'wait'},'changed')
    const reason=issue+' 以用户最新目标和画面为准。已达到就用 done 说明具体变化，旧记录可能过时。确有遗漏就继续，不要重复已生效的动作。需要用户判断时才 ask。'
    if (call) turn.output(call,{ok:!issue,review:true,reason})
    else turn.send('conversation.item.create',{item:{type:'message',role:'user',content:[{type:'input_text',text:reason}]}})
    return turn.observe(fresh)
  }
  const noActionQuestion = !call && !turn.steps && !turn.task.rejected &&
    /^(?:无法|不能|请问|你想|你希望|请确认|请告诉我|没有听清)/.test(message)
  if (noActionQuestion) return turn.complete(message,requestsAction(goal)?'ask':'complete')
  // Only take an extra observation on a doubtful finish, never before the first action.
  if (issue && !turn.task.warned && turn.task.last?.effect === 'unchanged' && turn.frame?.sample) {
    const fresh = await turn.nextFrame()
    if (!fresh || turn.phase === 'closed') return
    if (fresh.foreground !== turn.frame.foreground) return turn.stopFor('focus','窗口已变化，暂时无法确认结果。')
    if (screenEffect(turn.frame, fresh, turn.task.point) === 'changed') {
      turn.task.last.effect = 'changed'
      turn.frame = fresh
      turn.task.stalled = 0
      const reason = turn.task.issue(goal) || '画面刚刚变化。请先核对最新截图，不要重复操作。'
      if (call) turn.output(call,{ok:false,reason})
      turn.task.warned = true
      return turn.observe(fresh)
    }
  }
  if (!issue) {
    if (call) turn.output(call,{ok:true})
    return turn.complete(message)
  }
  const reason = issue+'根据用户要求、历史操作和最新画面，独立判断进度与下一步。'
  if (call) turn.output(call,{ok:false,reason})
  if (turn.task.warned || reviewed) return turn.complete('暂时无法确认完成。'+issue,'unverified')
  turn.task.warned = true
  turn.hooks.caption?.('正在核对操作结果…')
  if (!call) turn.send('conversation.item.create',{item:{type:'message',role:'user',
    content:[{type:'input_text',text:reason}]}})
  return retry(turn)
}
