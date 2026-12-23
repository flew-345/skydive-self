import fs from 'node:fs'
import path from 'node:path'
import {requestsAction} from './task-progress.mjs'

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

export class TaskManager {
  constructor(now=Date.now) { this.now=now; this.sequence=0 }
  clear() { this.saved=null; clearTimeout(this.expiry) }
  get current() {
    if(this.saved && this.now()-this.saved.at>=600000) this.clear()
    return this.saved
  }
  save(turn,status) {
    if(turn.control || !turn.goal || turn.goal.length>1200 ||
       (!turn.steps && !turn.task.work?.criteria.length && !requestsAction(turn.goal))) return
    const {goal,frame,steps,task,trail,launched,lastAction}=turn
    const old=this.current
    turn.jobId ??= ++this.sequence
    const same=old?.id===turn.jobId
    const anchor=frame && {id:frame.id,foreground:frame.foreground}
    const uncertain=!!turn.inFlight
    this.saved={id:turn.jobId,at:this.now(),goal,status,steps,uncertain,
      anchor:anchor || (same?old.anchor:null),task,trail:trail.slice(-16),
      launched:[...launched],lastAction,retries:turn.retries??0}
    clearTimeout(this.expiry)
    this.expiry=setTimeout(()=>this.clear(),600000)
    this.expiry.unref?.()
  }
  describe() {
    const m=this.current
    if(!m) return '当前没有可回顾的任务。'
    const pending=m.task.remaining(m.goal)
    const {strokes}=m.task.strokeStats
    const state=m.status==='complete'?'已结束，结果以画面为准':m.status==='running'?'执行中':'已暂停'
    const last=m.task.failures?.at(-1)
    const cause={parameters:'操作参数未通过校验',location:'控件位置未确认',effect:'操作后画面没有明显变化',planning:'需要换一种操作路径',guard:'操作受到限制',execution:'输入结果未确认'}
    const apps=m.task.launches.filter(Boolean).join('、')
    const goal=m.goal.replace(/sk-[\w.-]+/gi,'[密钥]').replace(/(?:密码|验证码|口令|密钥).*/,'敏感内容').slice(0,130)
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
  let seq=0
  return (event,fields={})=>{
    try {
      const row={time:new Date().toISOString(),run,seq:++seq,event}
      for(const key of ['job','turn','step','expectedStage','reportedStage','observation','commits','reviews','count','ms','hasGoal','sameWindow','uncertain','pending','hasText','auto','margin','related','audioMs','rms','unknown'])
        if(Number.isFinite(fields[key]) || typeof fields[key]==='boolean') row[key]=fields[key]
      for(const key of ['phase','status','action','effect','reason','intent','label','kind','strategy','detail'])
        if(typeof fields[key]==='string' && /^[a-z_]{1,32}$/.test(fields[key])) row[key]=fields[key]
      if(fs.statSync(file,{throwIfNoEntry:false})?.size>1024*1024)
        fs.renameSync(file,file+'.1')
      fs.appendFileSync(file,JSON.stringify(row)+'\n')
    } catch { /* Diagnostics must not interrupt an operation. */ }
  }
}

