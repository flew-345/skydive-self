import {Worker} from 'node:worker_threads'
import {fileURLToPath} from 'node:url'
import {changedFraction} from '../agent/work-state.mjs'
import {references,transition} from './temporal-note.mjs'
import {lookbackMs} from '../agent/history-window.mjs'

function open(){
  const path=fileURLToPath(new URL('../native/temporal-worker.cjs',import.meta.url))
  return new Worker(path.replace(/([\\/])app\.asar([\\/])/,'$1app.asar.unpacked$2'))
}
function bitmap(entry){
  const {width,height}=entry.image.getSize()
  const bytes=entry.image.toBitmap()
  // Electron can return a pooled or shared buffer. Transfer only our own copy.
  const data=new Uint8Array(bytes)
  return {width,height,data}
}
// This component cannot issue input or provider requests. One running job,
// one replaceable pending preview and at most one pending shadow comparison.
export class VisualTimeline{
  constructor({openWorker=open,notify=true,weak=false,limit=3,centers=false,transitions=false}={}){
    this.options={weak,limit,transitions}
    this.centers=centers
    this.openWorker=openWorker
    this.notify=notify
    this.reset()
  }
  reset(){
    const old=this.worker
    this.worker=this.running=this.pending=this.query=this.bookmark=null
    this.pendingEvents=[]
    this.index=[]
    this.offered=null
    this.lastNotice=this.changedTarget=undefined
    this.scope=this.log=null
    this.failed=false
    this.stats={analysisFrames:0,analysisSkipped:0,analysisPeakMs:0,analysisErrors:0,
      transientCount:0,noticeCount:0,shadowQueries:0,singleCount:0,listedCount:0,evictedCount:0}
    try{old?.terminate()?.catch?.(()=>{})}catch{}
  }
  invalidate(){
    const stats=this.stats
    this.reset()
    this.stats=stats
  }
  emit(event,data){
    try{this.log?.(event,data)}catch{}
  }
  fault(){
    const {scope}=this
    this.emit('timeline_error',{reason:'worker'})
    this.invalidate()
    this.scope=scope
    this.stats.analysisErrors++
    this.failed=true
  }
  offer(memory,frame,log){
    const generation=memory.generation
    if(this.scope!==generation){
      this.invalidate()
      this.scope=generation
      this.log=log
    }
    if(this.failed)return
    const entry=memory.hot.at(-1)
    if(!entry||entry.frameId!==frame.frameId)return
    try{
      if(!this.worker){
        const w=this.worker=this.openWorker()
        w.on('message',r=>{if(this.worker===w)this.reply(r)})
        const fail=()=>{if(this.worker===w)this.fault()}
        w.on('error',fail)
        w.on('exit',fail)
        w.unref?.()
      }
      if(this.pending)this.stats.analysisSkipped++
      this.pending=entry
      this.pump()
    }catch{this.fault()}
  }
  pump(){
    if(this.running||!this.worker)return
    try{
      const q=this.query
      if(q&&(!this.pending||this.pending.frameId>q.to)){
        this.query=null
        this.running=q
        this.worker.postMessage(q)
      }else if(this.pending){
        const entry=this.pending
        this.pending=null
        const msg={kind:'frame',id:entry.frameId,at:entry.at,...bitmap(entry)}
        this.running={kind:'frame',id:msg.id}
        this.worker.postMessage(msg,[msg.data.buffer])
      }
    }catch{this.fault()}
  }
  reply(r){
    const request=this.running
    if(!request)return
    this.running=null
    if(request.kind==='frame'){
      this.stats.analysisFrames++
      this.stats.analysisPeakMs=Math.max(this.stats.analysisPeakMs,r.elapsed)
      for(const e of r.events??(r.event?[r.event]:[])){
        if(!e.stable&&!e.single)continue
        if(e.stable)this.stats.transientCount++
        else this.stats.singleCount++
        while(this.pendingEvents.length && (this.pendingEvents.length>=144||e.until-this.pendingEvents[0].until>lookbackMs)){
          this.pendingEvents.shift()
          this.stats.evictedCount++
        }
        this.pendingEvents.push(e)
        this.emit('visual_transient',{frameId:e.peak,latestId:e.end,duration:e.until-e.at,stable:e.stable})
      }
    }else if(request.kind==='center'){
      if(r.failed)this.emit('center_skip',{clickId:request.clickId,reason:'inference'})
      else for(const [source,point] of [['reference',r.first],['recent',r.second]]){
        if(source==='recent'&&!r.pair)continue
        this.emit('visual_center',{clickId:request.clickId,frameId:request.from,latestId:request.to,
          kind:source,matched:!!point,offsetX:point?.dx,offsetY:point?.dy,score:point?.score,ms:r.elapsed,cropMs:request.cropMs})
      }
    }else{
      // No consumers besides the diagnostics log. In particular, no callback
      // to prepareClick, act, the task manager or the foreground model.
      this.emit('visual_shadow',{frameId:request.from,latestId:request.to,clickId:request.clickId,
        kind:r.method,offsetX:r.dx,offsetY:r.dy,count:r.steps,ms:r.elapsed,
        spanMs:r.spanMs,motionY:r.motionY,motionSteps:r.motionSteps,disagreement:r.disagreement})
    }
    this.pump()
  }
  inScope(memory,a,b){
    return this.scope===memory.generation&&a?.visualGeneration===this.scope&&
      b?.visualGeneration===this.scope&&!!a.foreground&&a.foreground===b.foreground&&
      a.id===b.id&&Number.isInteger(a.frameId)&&Number.isInteger(b.frameId)&&b.frameId>=a.frameId
  }
  compare(memory,reference,current,point,clickId){
    if(!this.worker||!this.inScope(memory,reference,current)||
      ![point?.x,point?.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1000))return
    // Compare pre-dispatch samples only. Store a possible change, never
    // a reference to raw pixels or a proposed replacement click.
    if(this.notify&&this.options.transitions&&current.frameId>reference.frameId &&
       changedFraction(reference,current,point)>.12){
      this.changedTarget={id:reference.frameId,at:reference.visualTime??reference.time,
        before:current.frameId,clickId}
    }
    this.stats.shadowQueries++
    this.query={kind:'trace',from:reference.frameId,to:current.frameId,x:point.x,y:point.y,clickId}
    this.pump()
  }
  // Called only by the already-sent input trace. Never wait for this probe.
  // Use the decision snapshot, not a history thumbnail stretched back up.
  afterClick(memory,reference,current,data,clickId){
    if(!this.centers||data?.status!=='sent'||!this.worker||!this.inScope(memory,reference,current))return
    const [x,y]=data.model??[]
    if(![x,y].every(v=>Number.isFinite(v)&&v>=0&&v<=1000))return
    const worker=this.worker
    setImmediate(()=>{
      if(this.worker!==worker||!this.inScope(memory,reference,current))return
      if(this.running||this.pending||this.query){this.emit('center_skip',{clickId,reason:'busy'});return}
      const t=performance.now()
      try{
        const block=frame=>{
          const image=frame.raw
          const {width,height}=image.getSize()
          const left=Math.round(x*(width-1)/1000)-32,top=Math.round(y*(height-1)/1000)-32
          if(left<0||top<0||left+64>width||top+64>height)return
          const bytes=image.crop({x:left,y:top,width:64,height:64}).toBitmap()
          if(bytes.length===16384)return new Uint8Array(bytes)
        }
        const a=block(reference),b=reference.frameId!==current.frameId?block(current):undefined
        if(!a){this.emit('center_skip',{clickId,reason:'edge'});return}
        const request={kind:'center',clickId,from:reference.frameId,to:current.frameId,cropMs:performance.now()-t}
        worker.postMessage({kind:'center',a,b},b?[a.buffer,b.buffer]:[a.buffer])
        this.running=request
      }catch{this.emit('center_skip',{clickId,reason:'crop'})}
    })
  }
  take(memory,reference,current,revision){
    // Only observations completed before this normal tool reply are eligible.
    // The popup may have appeared during inference, before the actual click.
    if(!this.notify||!this.inScope(memory,reference,current)||this.lastNotice===current.frameId)return
    const ready=this.pendingEvents.filter(e=>e.end<=current.frameId)
    this.pendingEvents=this.pendingEvents.filter(e=>e.end>current.frameId)
    const note=references(ready,memory.samples,reference,current,this.options)
    // Transient bookmarks have priority, including their single-event alias.
    // A durable transition may add one distinct ID without displacing them.
    const ids=note?.ids.slice()??[]
    const previous=this.changedTarget
    this.changedTarget=null
    let extra
    if(this.options.transitions&&ids.length<this.options.limit){
      const age=(current.visualTime??current.time)-previous?.at
      if(previous?.id===reference.frameId&&previous.before<current.frameId&&age>=0&&age<=Math.min(lookbackMs,memory.maxAge)&&
        !ids.includes(previous.id)&&memory.samples.some(s=>s.frameId===previous.id&&s.at===previous.at)){
        extra={id:previous.id,age,clickId:previous.clickId,text:'发出操作前，原估计点附近画面已变化。若要核对原对象，可用 look 的 lookback="event'+previous.id+'" 回看当时的全屏。变化原因未知。'}
      }else extra=transition(memory.samples,reference,current,ids)
    }
    if(!note&&!extra)return
    if(extra)ids.push(extra.id)
    this.lastNotice=current.frameId
    // The alias "event" is still local to a single bookmark. Keep exact
    // numeric references across decisions, without extending pixel lifetime.
    const records=note?.events.slice()??[]
    if(extra)records.push({id:extra.id,at:(current.visualTime??current.time)-extra.age,
      kind:extra.clickId?'beforeInput':'beforeChange'})
    this.index=this.index.filter(e=>e.revision===revision&&!ids.includes(e.id))
      .concat(records.map(e=>({...e,revision}))).slice(-12)
    // A later rearrangement can obscure what changed between adjacent views.
    // Keep the measured end frame available to the passive image selector.
    const ends=records.filter(e=>e.kind==='transient').map(e=>e.end)
    this.bookmark={ids,ends,id:note?.ids.length===1?note.ids[0]:ids.length===1?ids[0]:undefined,
      reference:current.frameId,revision}
    if(extra)this.emit('visual_transition',{frameId:extra.id,latestId:current.frameId,
      historyAge:extra.age,score:extra.change,clickId:extra.clickId,kind:extra.clickId?'target':'transition'})
    this.stats.noticeCount++
    this.stats.listedCount+=ids.length
    for(const id of ids){
      const sample=memory.samples.find(s=>s.frameId===id)
      this.emit('visual_notice',{frameId:id,latestId:current.frameId,count:ids.length,
        historyAge:(current.visualTime??current.time)-sample.at})
    }
    return [note?.text,extra?.text].filter(Boolean).join(' ')
  }
  // Read-only zoom does not consume the bookmark. Never remap the IDs.
  // Scope, exact ID, actual retention and age are still checked at recall.
  advanceLook(memory,reference,current){
    if(this.bookmark?.reference===reference.frameId && this.inScope(memory,reference,current))
      this.bookmark.reference=current.frameId
  }
  // A passive projection must not consume an offer or change recall permissions.
  retained(memory,frame,revision){
    if(!this.notify||!Number.isSafeInteger(revision)||!this.inScope(memory,frame,frame))return []
    const now=frame.visualTime??frame.time
    return this.index.filter(e=>e.revision===revision&&now>=e.at&&now-e.at<=Math.min(lookbackMs,memory.maxAge)&&
      e.id<=frame.frameId&&memory.samples.some(s=>s.frameId===e.id&&s.at===e.at))
  }
  // Expose only a small chronological subset which can actually be retrieved
  // from this surface. A previous packet's list never authorizes a later read.
  available(memory,frame,revision){
    this.offered=null
    if(!this.notify||!Number.isSafeInteger(revision)||!this.inScope(memory,frame,frame))return
    this.index=this.retained(memory,frame,revision)
    if(!this.index.length)return
    const now=frame.visualTime??frame.time
    const sorted=this.index.slice().sort((a,b)=>a.at-b.at)
    const selected=sorted.length>4?[sorted[0],...sorted.slice(-3)]:sorted
    this.offered={reference:frame.frameId,revision,ids:selected.map(e=>e.id)}
    return selected.map(e=>({lookback:'event'+e.id,ageMs:Math.round(now-e.at),kind:e.kind,regions:e.regions?.slice()}))
  }
  eventFrame(memory,reference,current,key='event',revision){
    if(!this.inScope(memory,reference,current))return
    const mark=this.bookmark
    if(mark?.reference===reference.frameId&&mark.revision===revision){
      if(key==='event')return mark.id
      const id=mark.ids.find(id=>key==='event'+id)
      if(id!==undefined)return id
    }
    if(this.offered?.reference===reference.frameId&&this.offered.revision===revision)
      return this.offered.ids.find(id=>key==='event'+id)
  }
}
