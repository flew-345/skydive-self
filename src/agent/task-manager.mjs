import {describeStop} from './diagnostics.mjs'
import {describeClick} from './click-trace.mjs'
import fs from 'node:fs'
import path from 'node:path'
import {DecisionAuthority} from './decision-authority.mjs'
import {TurnContext} from './turn-context.mjs'
import {TaskProgress,requestsAction} from './task-progress.mjs'

// Command grammar is deliberately anchored. Quoted text inside a new command
// must not be interpreted as a request to resume a suspended operation.
export function intent(text='') {
  const s=text.normalize('NFKC').replace(/[\s，。！？、,.!?]/gu,'').replace(/^(?:麻烦|请|你|帮我|先)+/,'')
  if (/^(?:停一下|停一停|等一会儿|稍等一下|先别操作了)$/.test(s)) return 'pause'
  if (/^(?:停|停止|取消|结束|别做了|不用了|算了|不要继续)(?:吧|了|执行|操作|当前任务|任务|一下)?$/.test(s)) return 'cancel'
  if (/^(?:等下|稍等|等一等|等一下|等等|暂停|停一下|等会儿|先别动)(?:吧|一下|任务|执行|操作)?$/.test(s)) return 'pause'
  if (/^(?:继续|恢复|接着)(?:执行|完成|做|操作)?(?:(?:上次|之前|刚才|刚刚|刚|原来|上一个|刚才那个)的?)?(?:那个|这个)?(?:任务|操作|指令|工作)?(?:吧|一下)?$/.test(s)) return 'resume'
  if (/^(?:继续|接着)(?:刚刚|刚才|上次)(?:没做完|没完成)的(?:任务|工作)$/.test(s)) return 'resume'
  if (/^(?:还|是否|能否|是不是|到底|现在|刚才|刚刚|之前|你)*(?:还记得|记得|记不记得|忘了|还知道|知道|做到哪|进行到哪|做完了没|任务进度|进度如何|进度怎么样|汇报进度|在干什么|在干嘛|在做什么|在做啥|做了什么|做什么|干什么|什么任务|还在做|还在干|我让你|我叫你|我刚才让你|我刚刚让你|为什么停|怎么停)/.test(s) &&
      /什么|干嘛|哪|进度|任务|吗|没有|了没|为什么停|怎么停|做啥/.test(s)) return 'status'
  return 'new'
}

// This is the durable (in-process) owner of progress. Never retain a socket,
// screenshot, audio buffer, or a reference to an Electron window here.
export class TaskSession {
  contextMemory=new TurnContext()
  goal=''
  direct=false
  get active(){return this.direct||!!this.goal}
  status='draft'
  question=''
  steps=0
  task=new TaskProgress()
  trail=[]
  authority=new DecisionAuthority()
  uncertain=false
  anchor=null
  bind(){
    this.authority.resetIdle()
    this.task.epoch=(this.task.epoch??0)+1
    this.task.advice=null
    return this.task.epoch
  }
  remember(record){
    this.trail.push(record)
    if(this.trail.length>16)this.trail.shift()
  }
  revise(changes){
    this.authority.resetIdle()
    const t=this.task
    for(const text of changes)t.work.supplement(text)
    // Preserve observation history, launch state and non-replay markers.
    this.question=''
    t.dialogueReview=null
    t.lastHelp=undefined
    t.lastRepairAt=0
    t.rejected=t.warned=false
    t.advice=null
    t.stalled=t.idle=t.replans=0
    t.reviewedAt=-1
    t.reviewEvidence=null
  }
  answer(text){
    this.revise([text])
    this.task.work.inputFocus=''
    this.status='running'
  }
  context(){
    return {goal:this.goal,question:this.question||undefined,steps:this.steps,recent:this.trail.slice(-16),work:this.task.work.view(),
      lastInputUncertain:this.uncertain}
  }
}

export class TaskManager {
  constructor(now=Date.now) { this.now=now; this.sequence=0 }
  recent=[]
  // No media, unconfirmed conclusions or pending instructions in cross-task memory.
  history(){
    this.recent=this.recent.filter(r=>this.now()-r.time<600000)
    return this.recent.slice(-4)
  }
  clear() {
    this.recent=[]
    this.saved?.contextMemory?.close()
    if(this.saved)this.saved.bind()
    this.saved=null
    clearTimeout(this.expiry)
  }
  get current() {
    if(this.saved && this.now()-this.saved.at>=600000)this.clear()
    return this.saved
  }
  save(turn,status) {
    const job=turn.job
    if(turn.control || !job?.active || job.goal.length>1200 || job.task.epoch!==turn.ownerEpoch)return
    if(!job.id){
      if(!job.steps && !job.task.work.changes.length && !job.task.work.criteria.length &&
         !requestsAction(job.goal) && !turn.hasTask)return
      if(this.saved && this.saved!==job){
        this.saved.contextMemory?.close()
        this.saved.bind()
      }
      job.id=++this.sequence
      this.saved=job
    }
    if(this.saved!==job)return
    const frame=turn.frame
    if(frame?.foreground)job.anchor={id:frame.id,foreground:frame.foreground}
    job.uncertain=!!turn.inFlight
    if(status==='complete' && job.status!=='complete'){
      this.recent=[...this.history(),{time:this.now(),id:job.id,request:job.goal,
        changes:job.task.work.changes.slice(-3),recent:job.trail.slice(-3)}].slice(-4)
      job.contextMemory.close()
    }
    job.status=status
    job.at=this.now()
    clearTimeout(this.expiry)
    this.expiry=setTimeout(()=>this.clear(),600000)
    this.expiry.unref?.()
    return job
  }
  // Revisions transfer execution authority without ending or copying the job.
  revise(turn,changes){
    if(turn.inFlight || !changes.length || turn.ownerEpoch!==turn.job.task.epoch)return
    turn.hasTask=true
    const job=this.save(turn,'running')
    if(!job?.anchor?.foreground || job.uncertain)return
    job.revise(changes)
    return job
  }
  canAttach(job,epoch){
    return !!job && this.current===job && job.task.epoch===epoch &&
      job.status!=='complete' && !job.uncertain && !!job.anchor?.foreground
  }
  describe() {
    const m=this.current
    if(!m) return '当前没有可回顾的任务。'
    if(m.status==='ask')return '等待你的回答。'+m.question
    const open=m.task.work?.openGoals
    const pending=open && open.revision===m.task.work.revision?open.items.map(item=>
      item.replace(/sk-[\w.-]+/gi,'[密钥]').replace(/(?:密码|验证码|口令|密钥).*/,'敏感内容').slice(0,80)):m.task.remaining(m.goal)
    const {strokes}=m.task.strokeStats
    const state=m.status==='complete'?'已结束，结果以画面为准':m.status==='running'?'执行中':m.status==='thinking'?'正在思考':m.status==='unverified'?'结果待核实':m.status==='stalled'?'尚未取得进展':'已暂停'
    const last=m.task.failures?.at(-1)
    const cause={parameters:'操作参数未通过校验',location:'控件位置未确认',effect:'操作后画面没有明显变化',planning:'需要换一种操作路径',guard:'操作受到限制',execution:'输入结果未确认'}
    const apps=m.task.launches.filter(Boolean).join('、')
    const goal=(m.goal||'本轮语音操作').replace(/sk-[\w.-]+/gi,'[密钥]').replace(/(?:密码|验证码|口令|密钥).*/,'敏感内容').slice(0,130)
    const changes=(m.task.work?.changes??[]).slice(-2).map(text=>text.replace(/^用户纠正：/,'')
      .replace(/sk-[\w.-]+/gi,'[密钥]').replace(/(?:密码|验证码|口令|密钥).*/,'敏感内容').slice(0,80))
    return '刚才的任务是「'+goal+'」。'+state+'。'+(changes.length?'已收到补充或纠正：'+changes.join('；')+'。':'')+(apps?'已确认窗口：'+apps+'。':'')+
      (m.uncertain?'最后一步结果未知，请先核对画面。':('已记录 '+(m.task.activeSteps+m.task.launches.length)+' 步。'))+
      (last && m.status!=='complete'?'最近遇到的问题：'+cause[last.kind]+'。':'')+
      (m.task.work?.current && m.status!=='complete'?'当前阶段：'+m.task.work.current+'。':'')+
      (strokes?'已画 '+strokes+' 笔。':'')+
      (pending.length && m.status!=='complete'?'待核对：'+pending.slice(0,5).join('、')+'。':'')
  }
  resumeBlock() {
    const m=this.current
    if(!m) return '没有可恢复的任务，请重新说明目标。'
    if(m.status==='ask')return '请直接回答刚才的问题。'+m.question
    if(m.status==='complete') return '上一项任务已结束。需要再做一次时请明确说明目标。'
    if(m.uncertain) return '上一步可能执行了一部分。请核对结果，并直接说明剩余步骤。'
    if(!m.anchor?.foreground) return '缺少原窗口信息，请重新说明剩余步骤。'
    return ''
  }
}

// Allow only internal event names, numbers, booleans and enumerated codes.
// Never serialize provider responses, exception text, labels, paths or goals.
export function eventLog(dir,run=Date.now()) {
  const file=path.join(dir,'task-events.jsonl')
  let seq=0,trace=[],recent=[]
  return (event,fields={})=>{
    try {
      const row={time:new Date().toISOString(),run,seq:++seq,event}
      for(const key of ['speechId','pendingVoice','retryable','errorGroup','version','job','turn','step','revision','epoch','goalChars','contextChars','expectedStage','reportedStage','observation','commits','reviews','count','ms','hasGoal','sameWindow','uncertain','pending','hasText','auto','margin','related','audioMs','rms','unknown',
        'holding','wasReady','closeCode','stalled','idle','inReview','frameAge','frameId','captureMs','prepareMs','sendMs','committed','videoTokens','audioTokens','inputTokens','outputTokens','decisionMs','overlayError','latestId','liveScale','panelX','panelY','panelW','panelH','panelHit','checkedX','checkedY','packetsRequested','packetsSent','clickId','elapsed','base','rank','support','shape','glyph','labelSupport','penalty','runner',
        'pointX','pointY','originX','originY','width','height','sourceX','sourceY','modelX','modelY','plannedX','plannedY','finalX','finalY','actualX','actualY','cursorDX','cursorDY','scale','offset','moved',
        'startX','startY','cursorReread','echoX','echoY','expectedX','expectedY','recheckX','recheckY','cursorCaughtUp',
        'contours','geometry','clipped','small','large','aspect','fill','distance','duplicate','contrast','centered','outside','boxes','eligible','nodes','inside','score',
        'historyCount','historyBytes','historySpan','anchorId','anchorOffset','previewMs','tailMs','spokenMs','firstImageMs','lastImageMs','historyAge','historyOffset',
        'sourceMs','sampleMs','resizeMs','encodeMs','intervalMs','visualAgeMs','fenceMs','feedbackReads',
        'jpegQuality','jpegBytes','encodeAttempts','reduced','cachedTokens',
        'feedFrames','feedSpanMs','feedFps','meanSourceMs','maxSourceMs','feedFailures','focusChanges',
        'analysisFrames','analysisSkipped','analysisPeakMs','analysisErrors','transientCount','noticeCount','singleCount','listedCount','evictedCount',
        'previousId','different','ambiguous','share','shadowQueries','offsetX','offsetY','spanMs','cropMs','motionY','motionSteps','disagreement','hotFrames','hotBytes','nativeFrames','electronFrames','idlePolls','lateReads','rssPeakMiB',
        'captureHr','nativeCapture','presentLagMs','scaleWorkerMs',
        'beforeId','afterId','shapeScore','refined','retry','preAgeMs','evidenceBytes','sampled','referenceAge','audioBytes','images','requestId','matched','httpStatus','discussion','hasImage','full','hasBefore','duration','draftLength','finalLength','updates','stable','changed','probeId'])
        if(Number.isFinite(fields[key]) || typeof fields[key]==='boolean') row[key]=fields[key]
      if(/^(?:[a-z_]{1,40}|[45]\d\d)$/.test(fields.providerCode??''))row.providerCode=fields.providerCode
      for(const key of ['request','audioSource','cause','inputPhase','delivery','phase','status','action','effect','reason','intent','label','kind','strategy','detail','stage'])
        if(typeof fields[key]==='string' && (/^[a-z_]{1,32}$/.test(fields[key]) || (key==='kind' && ['track-visual','unique-label','inside-editor'].includes(fields[key])))) row[key]=fields[key]
      if(fs.statSync(file,{throwIfNoEntry:false})?.size>1024*1024)
        fs.renameSync(file,file+'.1')
      fs.appendFileSync(file,JSON.stringify(row)+'\n')
      if(event==='utterance'||event==='new_speech')recent=[]
      recent.push(row)
      if(recent.length>120)recent.shift()
      const stopped=event==='end' && !row.wasReady && !['revision','status','quit','resume_button','interrupted'].includes(row.cause)
      if(stopped||event==='waiting_answer'){
        const related=recent.filter(r=>(r.turn==null||r.turn===row.turn)&&(!r.job||!row.job||r.job===row.job))
        const name=stopped?'last-stop.txt':'last-question.txt'
        try{fs.writeFileSync(path.join(dir,name),describeStop(related))}catch{}
      }
      if(event==='vision_start')trace=[]
      if(row.clickId && (!trace.length || (trace[0].turn===row.turn && trace[0].clickId===row.clickId))){
        if(trace.length || event==='vision_start')trace.push(row)
        if(trace.length && ['dispatch','click_aborted','input_result','observed','visual_advice','authority_block','visual_refresh','action_failed','speech_block','correction','ocr','end'].includes(event))
          fs.writeFileSync(path.join(dir,'last-click-trace.txt'),describeClick(trace))
      }
    } catch { /* Diagnostics must not interrupt an operation. */ }
  }
}
