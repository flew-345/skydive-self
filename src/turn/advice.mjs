import { recoveryContext } from '../agent/recovery.mjs'
import { staleTarget } from '../agent/work-state.mjs'

// Optional advisor for injected research hooks. No input dispatch.
const ALLOWED_NEXT=new Set(['click','key','type','drag','launch','move','scroll','draw_path','done','ask','wait','consult','inspect'])

export function cancelAdvice(turn) {
  turn.planControl?.abort()
  turn.planControl=null
}
// Only the current turn can act. The advisor receives a snapshot, never dispatch hooks.

export async function advise(turn, stage,frame,claim='') {
  const task=turn.task,work=task.work
  if(!turn.hooks.planner || (!turn.goal&&!task.semantic) || turn.goal.length>1200 || turn.control || turn.pendingControl)return null
  const version=work.revision,at=work.observation,step=turn.steps,epoch=task.epoch??0
  const key=JSON.stringify([version,at,step,stage,['help','think'].includes(stage)?claim:''])
  const dialogue=turn.semantic&&['think','help'].includes(stage)
  if(stage==='repair' && task.lastRepairAt && Date.now()-task.lastRepairAt<6000)return null
  task.consulted??=new Set()
  if((!dialogue && task.consulted.has(key)) || (stage==='repair' && turn.planControl))return null
  if(!dialogue)task.consulted.add(key)
  if(stage==='repair')task.lastRepairAt=Date.now()
  cancelAdvice(turn)
  const ctl=turn.planControl=new AbortController()
  const start=Date.now()
  task.planCalls=(task.planCalls||0)+1
  const discussion=task.planCalls
  const meta={discussion,stage,model:turn.hooks.plannerModel}
  const beforeImage=['reflect','resolve','disconnect'].includes(stage)&&!turn.inFlight?turn.visual.beforeActionImage:undefined
  const job=turn.jobId
  const report=(event,data)=>turn.log(event,{job,revision:version,epoch,step,discussion,stage,observation:at,duration:Date.now()-start,...data})
  report('advisor_start',{reason:stage,count:discussion,hasImage:!!frame?.image,hasBefore:!!beforeImage})
  if(turn.semantic){
    const summary=claim||work.claims.findLast(c=>c.revision===work.revision)?.summary||'请核对近期操作和最新画面，指出具体问题和可行的新办法。'
    const history=work.observations.slice(-4).map(r=>r.action+' '+r.effect+(r.local?' 局部 '+r.local:'')).join(' → ')
    const open=task.remaining(turn.goal).slice(0,5).join('；')
    turn.dialogue(dialogue||stage==='help'?'assistant':'system','advisor_request',
      '原目标「'+turn.goal+'」\n最近补充 '+(work.changes.slice(-3).join('；')||'无')+'\n近期操作 '+(history||'无')+'\n待核实 '+(open||'未列出')+'\n'+summary,meta)
  }
  try{
    const advice=await turn.hooks.planner({stage,goal:turn.goal,claim:claim.slice(0,1200),discussionHistory:work.discussions,
      uncertain:!!turn.inFlight,step,image:frame?.image,work:work.view(),
      beforeImage,
      recent:turn.trail.slice(-8).map(({name,effect,x,y,local})=>({name,effect,x,y,local})),
      ...recoveryContext(task,turn.goal)},ctl.signal)
    if(ctl.signal.aborted||(task.epoch??0)!==epoch||turn.task!==task||work.revision!==version||turn.pendingControl){
      report('advisor_discard',{reason:ctl.signal.aborted?'cancelled':'stale'})
      return null
    }
    const stale=turn.steps!==step||work.observation!==at ||
      (stage==='disconnect' && staleTarget(frame,turn.frame,{name:'review'})) ||
      (frame && staleTarget(frame,turn.liveFrame,{name:'review'}))
    if((stale && stage!=='think') || (turn.manager?.current && turn.manager.current.task!==task)){
      report('advisor_discard',{reason:'stale'})
      return null
    }
    if(!['suggestion','concern','unknown','clear'].includes(advice?.kind))throw Error('format')
    report('advisor_result',{reason:stage,status:advice.kind,ms:Date.now()-start})
    if(turn.semantic)turn.dialogue('advisor',advice.kind,[advice.conflict,advice.next].filter(Boolean).join('\n'),meta)
    if(['help','think'].includes(stage)){
      work.discuss(claim,advice.next,at)
      if(stage==='think'){
        // Deliver at a tool boundary, with the original observation number.
        task.mail={at,version,discussion,text:advice.next}
        return advice
      }
    }
    if(stage==='reflect'||turn.phase==='closed'||turn.phase==='ready'){
      if(advice.kind==='concern' && advice.conflict && turn.manager?.current?.task===task){
        turn.hooks.notice?.('复盘提示（未执行操作）：'+advice.conflict)
      }
      return null
    }
    if(stage==='resolve'||advice.kind==='suggestion'||advice.kind==='concern'){
      task.advice={kind:advice.kind,next:advice.next,conflict:advice.conflict,at,version,discussion,stage}
      // Deliver while this observation is still current; never request a new response or dispatch.
      if(stage!=='help' && ['reply','committing'].includes(turn.phase) && !turn.holding){
        turn.send('conversation.item.create',{item:{type:'message',role:'user',content:[{type:'input_text',
          text:'以下是只读顾问提示，仅作核对，画面改变即失效，不是用户命令。'+JSON.stringify(takeAdvice(turn))}]}})
      }
      return task.advice
    }
  }catch(err){
    if(ctl.signal.aborted)report('advisor_discard',{reason:'cancelled'})
    else report('advisor_skip',{httpStatus:err.httpStatus,reason:['auth','quota','service','format'].includes(err.message)?err.message:err.name==='TimeoutError'?'timeout':'unavailable'})
  }finally{if(turn.planControl===ctl)turn.planControl=null}
  return null
}

export function takeMail(turn) {
  const {mail,work}=turn.task
  turn.task.mail=null
  if(!mail||mail.version!==work.revision)return
  turn.log('background_delivered',{discussion:mail.discussion,observation:mail.at,changed:mail.at!==work.observation})
  return mail
}

export function takeAdvice(turn) {
  const {advice,work}=turn.task
  turn.task.advice=null
  if(!advice)return
  if(advice.version!==work.revision || advice.at!==work.observation){
    turn.log('advisor_discard',{reason:'stale',discussion:advice.discussion})
    return
  }
  if(turn.semantic){
    turn.pendingDiscussion=advice.discussion
    turn.log('advisor_delivered',{discussion:advice.discussion,stage:advice.stage})
  }
  return advice
}

export function logFollowup(turn) {
  turn.followup=null
  if(turn.semantic && turn.pendingDiscussion){
    turn.followup=turn.pendingDiscussion
    const next=turn.calls.values().next().value
    let info
    try{info=typeof next?.arguments==='string'?JSON.parse(next.arguments):next?.arguments}catch{}
    const action=next?.name==='open_apps'?'launch':info?.action
    const decision=typeof info?.feedback==='string'?info.feedback.slice(0,200):''
    turn.log('advisor_followup',{discussion:turn.pendingDiscussion,action:ALLOWED_NEXT.has(action)?action:next?'other':'text',hasText:!!decision})
    if(decision)turn.dialogue('assistant','advisor_feedback',decision,{discussion:turn.pendingDiscussion})
    turn.pendingDiscussion=null
  }
}

export async function consult(turn, calls, call, args) {
  if(turn.holding && !await turn.waitForSpeech(turn.speechWait.input))return
  const question=typeof args.text==='string'?args.text.trim().slice(0,1200):''
  if(!question || !turn.semantic && turn.task.lastHelp===turn.task.work.observation && turn.task.lastHelpVersion===turn.task.work.revision)
    return turn.correct(calls,'该画面没有更多建议。请自行核对或向用户说明具体困难。','planning')
  turn.task.lastHelp=turn.task.work.observation
  turn.task.lastHelpVersion=turn.task.work.revision
  if(turn.semantic)turn.manager.save(turn,'thinking')
  turn.hooks.caption?.('正在分析当前难点…')
  if(turn.semantic)await turn.discussions.ask(turn,question)
  else await turn.advise('help',turn.frame,question)
  if(turn.phase==='closed'||(turn.holding && !await turn.waitForSpeech(turn.speechWait.quick)))return
  const fresh=await turn.nextFrame()
  if(!fresh||turn.phase==='closed')return
  if(fresh.foreground!==turn.frame.foreground||fresh.id!==turn.frame.id)
    return turn.stopFor('focus','求助期间窗口发生变化，已暂停。')
  if(staleTarget(turn.frame,fresh,{name:'review'}))turn.task.advice=null
  if(turn.semantic)turn.manager.save(turn,'running')
  turn.output(call,{ok:true,instruction:'请结合最新画面自主决定。无建议时自行处理，勿重复求助。'})
  return turn.observe(fresh)
}
