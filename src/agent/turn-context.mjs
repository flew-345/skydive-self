import {ClickMemory} from './click-memory.mjs'
// Task-owned provenance. No sockets, PCM, screenshots or partial captions.
export class TurnContext {
  clicks=new ClickMemory()
  #spoken=[]
  // The ASR final is the actual input to the text/image actor. It survives
  // a clean visual review but is never included in cross-task history.
  hear(text){
    if(this.#closed||typeof text!=='string'||!text.trim())return
    this.#spoken.push(text.trim())
    if(this.#spoken.length>8)this.#spoken.splice(1,1)
  }
  spoken(){return this.#spoken.slice()}
  #next=0
  #entries=[]
  #closed=false
  #lifetime=new AbortController()
  get signal(){return this.#lifetime.signal}
  #attempts=[]
  #transition
  #windowChange
  #priorNotes=new WeakSet()
  isolate(work){
    for(const note of work.notes)this.#priorNotes.add(note)
    for(const claim of work.claims)this.#priorNotes.add(claim)
  }
  notes(work){return work.notes?.filter(note=>!this.#priorNotes.has(note))}
  start(segments){
    if(this.#closed)return
    const entry={id:++this.#next,segments:segments.map(s=>({
      probeId:s.marker?.probeId,at:s.marker?.at,ms:s.voice.length*100
    })),state:'pending'}
    this.#entries.push(entry)
    if(this.#entries.length>24)this.#entries.shift()
    return entry
  }
  heard(entry,answer,revision,control=false){
    if(!this.#entries.includes(entry)||entry.state!=='pending')return false
    entry.state=control?'control':answer?'recorded':'missing'
    entry.revision=revision
    return true
  }
  supplement(entry,text){
    if(!this.#entries.includes(entry)||entry.state!=='missing'||this.#closed)return false
    entry.state=text?'recalled':'unknown'
    if(text)entry.suggestion=text.slice(0,240)
    return true
  }
  close(){
    this.clicks.clear()
    this.#spoken=[]
    this.#closed=true
    this.#lifetime.abort()
    this.#entries=[]
    this.#attempts=[]
    this.#transition=undefined
    this.#windowChange=undefined
  }
  get active(){return !this.#closed}
  gap(entry){
    if(entry?.state==='pending' && this.#entries.includes(entry))entry.state='gap'
  }
  reminders(){
    return this.#entries.filter(e=>e.state==='recalled').slice(-8)
      .map(e=>({id:e.id,afterRevision:e.revision,unverified:e.suggestion}))
  }
  // Handles never leave the task. Keep the result through wait/zoom/review,
  // including a DS6 provider rotation. A new input replaces the old evidence.
  windowEvidence(frame,revision){
    const change=this.#windowChange
    if(!change||!frame||change.revision!==revision||change.to!==frame.foreground||
       change.display!==frame.id||change.generation!==frame.visualGeneration)return
    const meaning={
      gone:'系统已查不到操作前的窗口。',
      minimized:'操作前的窗口仍存在，已最小化。',
      hidden:'操作前的窗口仍存在，已隐藏。',
      present:'操作前的窗口仍存在，当前在另一个窗口。',
      unknown:'原窗口是否还在未知。'
    }[change.status]
    return {requestId:change.requestId,previous:change.status,
      observation:'该次输入后前台换成了另一个窗口。'+meaning+
      '即使位置和图标相同，新窗口也不是原操作对象。若要求只针对原窗口，核实原结果，不要把同一动作再做给新窗口。'}
  }
  receipt({requestId,issuedAt,before},action,window,local,revision,after,readState){
    // Keep handles local and ephemeral. Report only the observed switch,
    // never decide whether returning to the original window was intentional.
    const prev=this.#transition
    const from=before?.foreground,to=after?.foreground
    this.#windowChange=undefined
    if(from&&to&&from!==to&&before.id===after.id){
      let status='unknown'
      try{
        const actual=readState?.(from)
        if(['gone','minimized','hidden','present'].includes(actual))status=actual
      }catch{}
      this.#windowChange={requestId,revision,to,display:after.id,generation:after.visualGeneration,status}
    }
    const switchWindow=action.name==='click'&&from&&to&&from!==to&&before.id===after.id
    const returned=!!(switchWindow&&prev&&prev.id+1===requestId&&prev.revision===revision&&
      prev.display===before.id&&prev.from===to&&prev.to===from)
    this.#transition=switchWindow?{id:requestId,revision,display:before.id,from,to}:undefined
    this.#attempts.push({id:requestId,issuedAt,revision,action:action.name,
      ...(this.#windowChange?{windowChanged:true,previousWindow:this.#windowChange.status}:{}),
      ...(returned?{returnedToPriorWindow:true}:{}),
      ...(action.name==='click'?{point:[Math.round(action.x),Math.round(action.y)]}:{}),
      decision:window.frameId,before:window.beforeId,after:window.afterId,
      scene:window.afterInput,local,drift:window.duringDecision})
    if(this.#attempts.length>12)this.#attempts.shift()
    return returned
  }
  project(job,mode='resume'){
    const state=job.context()
    const work=state.work
    const suggestions=this.reminders()
    if(mode==='resume'){
      const progress=work.modelClaims.filter(c=>c.kind==='progress'&&!this.#priorNotes.has(c))
      if(progress.length)state.previousEstimate=progress
    }
    delete work.modelClaims
    delete work.latestChange
    work.notes=this.notes(work)
    if(mode==='identify'||mode==='review'){
      state.work={revision:work.revision,changes:work.changes,observation:work.observation,
        observed:work.observed.slice(-2)}
      state.recent=state.recent.slice(-3).map(({name,effect,local})=>({name,effect,local}))
    }
    const at=this.#entries.at(-1)?.segments[0]?.at
    if(this.#attempts.length)state.receipts=this.#attempts.slice(mode==='resume'?-4:-2)
      .map(({issuedAt,point,...r})=>({...r,...(mode==='resume'&&point?{point}:{}),
        ...(Number.isFinite(at)&&Number.isFinite(issuedAt)?{msFromSpeech:issuedAt-at}:{})}))
    if(suggestions.length)state.voiceHints=suggestions
    const missing=this.#entries.filter(e=>['missing','unknown','gap'].includes(e.state))
    if(missing.length)state.speechGaps=missing.slice(-4).map(e=>e.id)
    const order=this.#entries.filter(e=>e.state==='recorded').map(e=>({id:e.id,revision:e.revision})).slice(-16)
    if(order.length)state.speechOrder=order
    return state
  }
}

export const voiceGuide='听本次原声。新增、修改、撤销或回答时随操作写 answer，尽量保留原话、顺序与指代。已有 goal 勿重复。任务内声音按原约定判断，不写入修改。只有用户明确要求助手停下才暂停助手。'
export const memoryGuide='goal 与 changes 是对原要求和后续修改的理解，较晚的修改只覆盖相应部分。voiceHints 是按原时序补回的未核实片段，只辅助回忆，不能授权、改口或叫停。speechGaps 表示摘要缺失。动作仅表示尝试，画面变化不等于成功。'
export const inspectGuide='重新辨认。以说话时可见的特征确认对象，若对象换位只在最新全屏寻找。指代性描述中的物体名称可能是之前的猜测，核对原图，不沿用旧位置。'
export const reviewGuide='独立观察当前全屏。先辨认实际对象、来源及当前状态，再和有效要求对照。画面没显示的内容不能从任务名补齐。证据不够时可 look、等变化或继续寻找；确实缺信息可 ask。只在确认结果后 done，写出实际可见的新依据。'
