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
      observation:'该次输入前后的前台窗口不同。'+meaning}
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
        ...(work.boundary?{boundary:work.boundary}:{}),
        observed:work.observed.slice(-2)}
      state.recent=state.recent.slice(-3).map(({name,effect,local})=>({name,effect,local}))
    }
    const at=this.#entries.at(-1)?.segments[0]?.at
    if(this.#attempts.length)state.receipts=this.#attempts.slice(mode==='resume'?-4:-2)
      .map(({issuedAt,point,...r})=>({...r,...(point?{point}:{}),
        ...(Number.isFinite(at)&&Number.isFinite(issuedAt)?{msFromSpeech:issuedAt-at}:{})}))
    if(suggestions.length)state.voiceHints=suggestions
    const missing=this.#entries.filter(e=>['missing','unknown','gap'].includes(e.state))
    if(missing.length)state.speechGaps=missing.slice(-4).map(e=>e.id)
    const order=this.#entries.filter(e=>e.state==='recorded').map(e=>({id:e.id,revision:e.revision})).slice(-16)
    if(order.length)state.speechOrder=order
    return state
  }
}

export const inspectGuide='结合说话时的线索和当前画面，独立辨认用户所指的对象。'
export const reviewGuide='本轮复核先前操作。原话用于核对结果，没有要求再做一遍。请从当时的画面和用户原话辨认原对象，对照现在的画面，确认实际变化、仍未满足的要求和意外影响。'
