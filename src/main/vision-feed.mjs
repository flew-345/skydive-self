import {changedFraction,linkSample,sampleDelay} from '../agent/work-state.mjs'
import {screenEffect} from '../agent/screen-effect.mjs'
import {VisionCadence} from './vision-cadence.mjs'
import {eventKey} from './temporal-note.mjs'
import {VisualMemory} from './visual-memory.mjs'
import {FeedbackWindow,watchResponse} from './feedback-window.mjs'

// One producer per active conversation. Samples stay local until chosen by a
// consumer. A fence refers to capture START, never to when its promise resolves.
export class VisionFeed {
  constructor(capture,{budget=48*1024*1024,maxFrames=12,maxAge=2000,memory,timeline,evidence,adaptive=false}={}){
    Object.assign(this,{capture,budget,maxFrames,maxAge})
    this.memory=new VisualMemory(memory)
    this.timeline=timeline
    this.evidence=evidence
    this.adaptive=adaptive
    this.sequence=0
    this.generation=0
    this.history=[]
    this.bytes=0
  }
  get latest(){return this.history.at(-1)?.frame}
  startSpeech(owner,markers){
    let lastSpeechImage=-Infinity
    this.start(owner,frame=>{
      if(owner!==this.owner || owner.phase==='closed')return
      owner.liveFrame=frame
      // Local sampling continues while a response is in flight. Only
      // observe() can supply a tool follow-up or a requested history pair.
      if(owner.working || owner.finished || frame.time-lastSpeechImage<1000)return
      try{
        owner.image(frame)
        lastSpeechImage=frame.time
        // owner.image already materialized this JPEG. Don't encode on the
        // high frequency background path or keep a second raw desktop.
        if(this.record&&owner.frame===frame)this.memory.keepSpeechImage(frame)
      }catch{owner.log?.('capture_failure',{reason:'encode'})}
    },{...markers,record:!!owner.historyEnabled})
  }
  start(owner,publish,{speechAt,edit,record=true}={}){
    if(this.owner===owner)return
    this.stop()
    this.owner=owner
    this.metrics={frames:0,failures:0,focusChanges:0,sourceCount:0,sourceTotal:0,sourceMax:0,
      nativeFrames:0,electronFrames:0,idlePolls:0,lateReads:0,rssPeakMiB:0}
    this.publish=publish
    this.record=record
    this.cadence=record&&this.adaptive?new VisionCadence():null
    if(record)this.memory.start(speechAt,edit)
    this.schedule(0)
  }
  stop(){
    clearTimeout(this.timer)
    const stats=this.stats(),owner=this.owner
    this.owner=this.publish=null
    this.metrics=null
    this.bytes=0
    this.history.length=0
    this.cadence=null
    this.inspection?.abort()
    this.inspection=this.lastRead=null
    this.timeline?.reset()
    this.memory.clear()
    this.run=null
    this.generation++
    this.capture?.close?.()
    if(stats.feedFrames||stats.feedFailures){
      try{owner?.log?.('capture_summary',stats)}catch{}
    }
  }
  // One bounded summary per live feed, including frames that never go to the cloud.
  stats(){
    const m=this.metrics
    if(!m)return {}
    const span=m.frames>1?m.last-m.first:0
    return {...this.timeline?.stats,feedFrames:m.frames,feedSpanMs:Math.round(span),nativeFrames:m.nativeFrames,
      electronFrames:m.electronFrames,idlePolls:m.idlePolls,lateReads:m.lateReads,rssPeakMiB:m.rssPeakMiB,
      feedFps:span>=1?Math.round(100000*(m.frames-1)/span)/100:undefined,
      meanSourceMs:m.sourceCount?Math.round(m.sourceTotal/m.sourceCount):undefined,
      maxSourceMs:m.sourceCount?m.sourceMax:undefined,feedFailures:m.failures,focusChanges:m.focusChanges}
  }
  count(frame){
    const m=this.metrics
    m.last=performance.now()
    if(m.frames===0)m.first=m.last
    if(m.frames%5===0)m.rssPeakMiB=Math.max(m.rssPeakMiB,Math.round(process.memoryUsage.rss()/1048576))
    m.frames++
    if(frame.nativeCapture)m.nativeFrames++
    else if(frame.nativeCapture===false)m.electronFrames++
    const route=frame.nativeCapture?'dxgi':frame.captureRoute
    if(route==='driver_wait')m.lateReads++
    if(route&&route!=='idle'&&route!==m.route){
      m.route=route
      this.owner?.log?.('capture_route',{kind:route,captureHr:frame.captureHr})
    }
    if(Number.isFinite(frame.sourceMs)){
      m.sourceCount++
      m.sourceTotal+=frame.sourceMs
      m.sourceMax=Math.max(m.sourceMax,frame.sourceMs)
    }
  }
  schedule(ms){
    clearTimeout(this.timer)
    const generation=this.generation
    this.timer=setTimeout(()=>this.read(0,true).catch(()=>{
      if(generation===this.generation)this.owner?.log?.('capture_failure',{reason:'background'})
    }),ms)
    this.timer.unref?.()
  }
  remember(frame){
    const prev=this.latest
    if(prev && (prev.id!==frame.id || prev.foreground!==frame.foreground ||
      prev.scaleFactor!==frame.scaleFactor || prev.bounds.x!==frame.bounds.x || prev.bounds.y!==frame.bounds.y ||
      prev.bounds.width!==frame.bounds.width ||
      prev.bounds.height!==frame.bounds.height || frame.time<prev.time)){
      this.history.length=0
      this.bytes=0
    }
    if(this.latest)frame.intervalMs=frame.time-this.latest.time
    linkSample(this.latest,frame)
    frame.change=changedFraction(this.latest,frame)
    const {width,height}=frame.pixelSize??frame.raw?.getSize?.()??frame.bounds
    const bytes=width*height*4+(frame.sample?.length??0)
    this.history.push({frame,bytes})
    this.bytes+=bytes
    while(this.history.length>1 && (this.history.length>this.maxFrames || this.bytes>this.budget ||
      frame.time-this.history[0].frame.time>this.maxAge))this.bytes-=this.history.shift().bytes
    if(this.record===false)return
    const start=performance.now()
    const oldScope=this.memory.generation
    try{this.memory.remember(frame)}
    catch{this.owner?.log?.('memory_skip',{reason:'preview'})}
    if(this.memory.generation!==oldScope){
      this.inspection?.abort()
      this.lastRead=null
    }
    Object.defineProperty(frame,'visualGeneration',{value:this.memory.generation,configurable:true})
    frame.previewMs=Math.round(performance.now()-start)
    if(this.timeline){
      const owner=this.owner
      try{
        if(!frame.foreground)this.timeline.invalidate()
        else this.timeline.offer(this.memory,frame,(event,data)=>{
          if(owner===this.owner)owner.log?.(event,data)
        })
      }catch{ /* An optional observation must never affect the live frame. */ }
    }
  }
  rememberRead(owner,current,past){
    const revision=owner.task?.work?.revision
    this.lastRead=past?{on:current.frameId,id:past.frameId,
      ...(revision!=null?{revision}:{}),...(past.source==='speech'?{speech:true}:{})}:null
  }
  recall(owner,request,reference,current){
    if(!owner || owner!==this.owner || reference?.visualGeneration!==this.memory.generation ||
       current?.visualGeneration!==this.memory.generation)return
    let past
    if(request==='reference'||request==='same'){
      if(!this.evidence)return
      const last=this.lastRead
      const repeat=request==='same'&&last&&last.on===reference.frameId&&
        last.revision===owner.task?.work?.revision
      if(request==='reference')past=this.memory.recall('event',reference,current,reference.frameId)
      else if(repeat){
        // The speech anchor has its own lifetime and may also have a full
        // JPEG. A bare event lookup loses both once the ring has moved on.
        const hit=this.memory.recall(last.speech?'speech':'event',reference,current,last.id)
        if(hit&&Number.isSafeInteger(last.id)&&hit.frameId===last.id)past=hit
      }
    }else if(eventKey(request)){
      const id=this.timeline?.eventFrame(this.memory,reference,current,request,owner.task?.work.revision)
      past=this.memory.recall('event',reference,current,id)
    }else past=this.memory.recall(request,reference,current)
    // Reuse only a reference that passed the memory's existing scope and
    // lifetime checks. A rollover deliberately has no encoded reference.
    if(past && request==='reference' && reference===owner.frame &&
       past.frameId===reference.frameId && reference.image)
      past={...past,image:reference.image,full:true}
    this.rememberRead(owner,current,past)
    return past
  }
  async compareHistory(owner,past,current,point){
    if(!owner||this.owner!==owner||!this.evidence)return
    const revision=owner.task?.work?.revision
    const pair=this.memory.evidencePair(past.frameId,current,past.source)
    if(!pair)return
    this.inspection?.abort()
    const ctl=this.inspection=new AbortController()
    const valid=()=>!ctl.signal.aborted&&owner===this.owner&&current.visualGeneration===this.memory.generation&&
      revision===owner.task?.work?.revision
    let detail
    try{
      detail=await this.evidence(pair,current,point,ctl.signal,(event,data)=>{
        if(valid())owner.log?.(event,data)
      })
    }catch{if(valid())owner.log?.('visual_evidence',{status:'unavailable',frameId:past.frameId})}
    finally{if(this.inspection===ctl)this.inspection=null}
    if(!valid())return {expired:true}
    const latest=this.latest
    if(!latest||!this.memory.evidencePair(past.frameId,latest,past.source))return {expired:true}
    this.rememberRead(owner,latest,past)
    return {detail,latest,ageMs:latest.visualTime-pair.anchor.at,
      deltaMs:latest.visualTime-current.visualTime}
  }
  async read(fence=0,background=false){
    const generation=this.generation
    const since=fence?Date.now():0
    if(!this.owner)throw Error('No frame')
    if(this.run && this.run.id<=fence){
      try{await this.run.promise}catch{}
      if(this.generation!==generation)throw Error('No frame')
    }
    if(this.run){
      const pending=await this.run.promise
      if(this.generation!==generation)throw Error('No frame')
      // A demand that joined a silent background poll still needs pixels.
      return (pending||background)?pending:this.read()
    }
    clearTimeout(this.timer)
    const run=this.run={id:++this.sequence}
    const start=performance.now()
    let interval=350
    run.promise=Promise.resolve().then(()=>{
      if(this.run!==run)throw Error('No frame')
      return this.capture({background,since})
    }).catch(error=>{
      if(this.run===run){
        this.metrics.failures++
        if(error.message==='Focus changed'){
          this.metrics.focusChanges++
          this.inspection?.abort()
          this.lastRead=null
          this.timeline?.invalidate()
          this.memory.clear()
          this.history.length=0
          this.bytes=0
        }
      }
      throw error
    }).then(frame=>{
      if(this.run!==run)throw Error('No frame')
      if(!frame){
        if(!background)throw Error('No frame')
        this.metrics.idlePolls++
        interval=this.cadence?.delay(null,performance.now(),!!this.timeline?.pending)??200
        return null
      }
      frame.frameId=run.id
      frame.captureMs=Math.round(performance.now()-start)
      frame.visualTime??=frame.time-Math.round(frame.captureMs/2)
      Object.defineProperty(frame,'captureStart',{value:start,configurable:true})
      const previous=this.latest
      try{this.remember(frame)}
      finally{if(frame.preview)delete frame.preview}
      this.count(frame)
      // A fresh frame on demand always preempts this background cadence.
      interval=this.cadence?.delay(frame,performance.now(),!!this.timeline?.pending)??sampleDelay(previous,frame)
      this.publish?.(frame)
      return frame
    }).finally(()=>{
      if(this.run===run){
        this.run=null
        this.schedule(Math.max(12,interval-(performance.now()-start)))
      }
    })
    return run.promise
  }
  async feedback(before,action,budgetMs){
    const generation=this.generation,start=performance.now()
    // Ignore anything already in flight when the OS accepted the action.
    let frame=await this.read(this.sequence)
    const fenceMs=Math.max(0,Math.round(frame.captureStart-start))
    let feedbackReads=1
    // Explicit budgets (in particular the focus-recovery read) retain
    // their old meaning. Extra samples stay local, newest frame wins.
    if(budgetMs===undefined && before.sample?.length===160*90*4 && watchResponse(action)){
      const window=new FeedbackWindow(before,action)
      while(true){
        const elapsed=Math.round(performance.now()-start)
        const status=window.inspect(frame,elapsed)
        if(status){
          frame.feedbackWindow={status,ms:elapsed,changed:Math.round(window.peak*1000)/1000,
            stable:Math.max(0,elapsed-window.lastChange)}
          frame.fenceMs=fenceMs
          frame.feedbackReads=feedbackReads
          return frame
        }
        const delay=Math.min(window.limit-elapsed,Math.max(55,Math.min(95,frame.captureMs)))
        await new Promise(resolve=>setTimeout(resolve,delay))
        if(generation!==this.generation)throw Error('No frame')
        frame=await this.read()
        feedbackReads++
      }
    }
    budgetMs??=240
    // A small background change used to break the loop even when the actor
    // was told "unchanged". For clicks use the same scale as feedback and
    // keep watching within the existing budget for a delayed response.
    const quiet=()=>action.name==='click' && Number.isFinite(action.x)?
      screenEffect(before,frame,action)==='unchanged' :
      changedFraction(before,frame)<.001 &&
        !(Number.isFinite(action.x)&&changedFraction(before,frame,action)>0)
    while(generation===this.generation && action && action.name!=='wait' &&
          frame.foreground===before.foreground && frame.id===before.id &&
          frame.sample && before.sample &&
          quiet()){
      const rest=budgetMs-(performance.now()-start)
      if(rest<=0)break
      await new Promise(resolve=>setTimeout(resolve,Math.min(rest,Math.max(16,frame.captureMs))))
      if(generation!==this.generation)throw Error('No frame')
      frame=await this.read()
      feedbackReads++
    }
    frame.fenceMs=fenceMs
    frame.feedbackReads=feedbackReads
    return frame
  }
}
