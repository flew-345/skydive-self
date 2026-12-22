import { setTimeout as delay } from 'node:timers/promises'
import { visualSample, screenEffect, ignoreOwnOverlays } from '../agent/screen-effect.mjs'
import { frameSize } from './desktop.mjs'

let sequence = 0
export const rates = { speech:3, thinking:4, moving:10, loading:10, drag:15 }
export const coords = a => Object.fromEntries(['x','y','toX','toY'].filter(k=>Number.isFinite(a?.[k])).map(k=>[k,a[k]]))
export const positioned = p => [p?.x,p?.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1000)
const clamp = (n,min,max) => Math.max(min,Math.min(max,n))

// Candidate rectangles use the same 0..1000 coordinate space as actions:
// top-left corner plus width/height. Invalid rectangles are ignored.
export function normalizeRegion(region) {
  if (!region || !['x','y','width','height'].every(k => Number.isFinite(region[k]))) return null
  const x0 = clamp(region.x,0,1000), y0 = clamp(region.y,0,1000)
  const x1 = clamp(region.x + region.width,0,1000), y1 = clamp(region.y + region.height,0,1000)
  return x1 > x0 && y1 > y0 ? { x:x0, y:y0, width:x1-x0, height:y1-y0 } : null
}

export function makeFrame(raw, meta) {
  const size = raw.getSize()
  if (raw.isEmpty() || !size.width || !size.height) throw Error('Empty screen')
  return {...meta, ...size, raw, sample:visualSample(raw), frame_id:++sequence, time:meta.time??Date.now()}
}

function jpeg(raw) {
  let {width,height} = raw.getSize()
  const target = frameSize(width,height)
  if (target.width!==width || target.height!==height) raw=raw.resize(target)
  for (let pass=0;pass<3;pass++) {
    for (const quality of [86,76,65,54,42]) {
      const jpeg=raw.toJPEG(quality)
      if (jpeg.length && jpeg.length<=190*1024)
        return {...raw.getSize(),quality,bytes:jpeg.length,image:jpeg.toString('base64')}
    }
    raw=raw.resize({width:Math.round(raw.getSize().width*.78)})
  }
  throw Error('Frame too large')
}

// Crop native pixels before resizing or JPEG encoding. Rectangles are also
// returned in full-screen model coordinates for mapping zoom actions back.
export function zoom(frame, point) {
  if (!positioned(point) || !frame.raw) return null
  const {width:w,height:h}=frame
  const width=clamp(Math.round(w*(point.width??280)/1000),Math.min(w,96),Math.min(w,1280))
  const height=clamp(Math.round(h*(point.height??300)/1000),Math.min(h,96),Math.min(h,900))
  const x=clamp(Math.round((w-1)*point.x/1000-width/2),0,w-width)
  const y=clamp(Math.round((h-1)*point.y/1000-height/2),0,h-height)
  const rect={x,y,width,height}
  const region={x:x*1000/(w-1),y:y*1000/(h-1),width:(width-1)*1000/(w-1),height:(height-1)*1000/(h-1)}
  const crop=frame.raw.crop(rect)
  const image=width<640 && height<450 ? crop.resize({width:width*2,height:height*2,quality:'best'}) : crop
  return {...jpeg(image),region,rect,frame_id:frame.frame_id,time:frame.time,backend:frame.backend,layers:frame.layers}
}

export function encodeObservation(frame, point) {
  if (!frame.raw) return frame
  return {...frame,...jpeg(frame.raw),nativeSize:{width:frame.width,height:frame.height},zoom:zoom(frame,point)}
}

export function mapZoom(args, region) {
  if (!args || args.space===undefined) return args
  const {space,...rest}=args
  if (space==='screen') return rest
  if (space!=='zoom' || !region || !positioned(rest)) return null
  const map=(x,y)=>[Math.round(region.x+region.width*x/1000),Math.round(region.y+region.height*y/1000)]
  ;[rest.x,rest.y]=map(rest.x,rest.y)
  if (rest.action==='drag') {
    if (!positioned({x:rest.toX,y:rest.toY})) return null
    ;[rest.toX,rest.toY]=map(rest.toX,rest.toY)
  }
  return rest
}
export function covers(frame, point) {
  if (!positioned(point)) return []
  const {x,y,width,height}=frame.bounds
  const px=x+point.x*(width-1)/1000, py=y+point.y*(height-1)/1000
  return (frame.layers??[]).filter(r=>px>=r.x&&py>=r.y&&px<r.x+r.width&&py<r.y+r.height).map(r=>r.kind)
}

function regionCovered(frame,region) {
  const r=normalizeRegion(region)
  if(!r)return []
  const found=[]
  for(const layer of frame?.layers??[]) {
    if(layer?.kind!=='checklist' && layer?.kind!=='panel')continue
    const l=layerRect(layer,frame)
    if(l && r.x<l.x+l.width && r.x+r.width>l.x && r.y<l.y+l.height && r.y+r.height>l.y)found.push(layer.kind)
  }
  return found
}

function diff(a,b,threshold=80) {
  if (!a || !b || a.length!==b.length) return 0
  let n=0
  for(let i=0;i<a.length;i+=4)
    if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>threshold)n++
  return n/(a.length/4)
}

function layerRect(layer,frame) {
  const {x,y,width,height}=frame.bounds
  if (!layer || !(width>1) || !(height>1) || !['x','y','width','height'].every(k=>Number.isFinite(layer[k]))) return null
  return {
    x:(layer.x-x)*1000/(width-1), y:(layer.y-y)*1000/(height-1),
    width:layer.width*1000/(width-1), height:layer.height*1000/(height-1),
  }
}

// Own cursor/subtitle pixels must not make a static target look changed.
// The cursor is already ignored by localDiff; candidate regions need the same
// treatment because they are often larger or offset from the action point.
function maskOverlay(target,source,frame,region,width,height) {
  for(const layer of frame?.layers??[]) {
    if(layer?.kind!=='cursor' && layer?.kind!=='subtitle') continue
    const l=layerRect(layer,frame)
    if(!l) continue
    const left=Math.max(region.x,l.x), top=Math.max(region.y,l.y)
    const right=Math.min(region.x+region.width,l.x+l.width), bottom=Math.min(region.y+region.height,l.y+l.height)
    if(right<=left || bottom<=top) continue
    const x0=clamp(Math.floor((left-region.x)*width/region.width),0,width-1)
    const x1=clamp(Math.ceil((right-region.x)*width/region.width),x0+1,width)
    const y0=clamp(Math.floor((top-region.y)*height/region.height),0,height-1)
    const y1=clamp(Math.ceil((bottom-region.y)*height/region.height),y0+1,height)
    for(let y=y0;y<y1;y++) for(let x=x0;x<x1;x++) {
      const at=(y*width+x)*4
      source.copy(target,at,at,at+4)
    }
  }
}

// Compare only a normalized candidate rectangle. Whole-screen sampling (160x90)
// misses small controls, and a 24% global threshold fails when one small button
// moves. This is used for UIA candidate bounds and keeps cursor/subtitle noise
// out of the decision.
export function regionDiff(a,b,candidate) {
  const region=normalizeRegion(candidate)
  if(!region || !a || !b) return 0
  if(a.raw && b.raw) {
    const as=a.raw.getSize(), bs=b.raw.getSize()
    const part=(frame,size)=>{
      const {width:w,height:h}=size
      const left=clamp(Math.floor(region.x*(w-1)/1000),0,w-1)
      const top=clamp(Math.floor(region.y*(h-1)/1000),0,h-1)
      const right=clamp(Math.floor((region.x+region.width)*(w-1)/1000)+1,left+1,w)
      const bottom=clamp(Math.floor((region.y+region.height)*(h-1)/1000)+1,top+1,h)
      const crop=frame.raw.crop({x:left,y:top,width:right-left,height:bottom-top})
      const scale=Math.min(1,160/(right-left),90/(bottom-top))
      const width=Math.max(1,Math.round((right-left)*scale)), height=Math.max(1,Math.round((bottom-top)*scale))
      const bitmap=width!==right-left || height!==bottom-top
        ? crop.resize({width,height,quality:'good'}).toBitmap()
        : crop.toBitmap()
      return {bitmap,width,height}
    }
    const pa=part(a,as), pb=part(b,bs)
    if(pa.bitmap.length!==pb.bitmap.length || pa.width!==pb.width || pa.height!==pb.height)
      return maskedDiff(a,b,65)
    maskOverlay(pa.bitmap,pb.bitmap,a,region,pa.width,pa.height)
    maskOverlay(pa.bitmap,pb.bitmap,b,region,pa.width,pa.height)
    return diff(pa.bitmap,pb.bitmap,65)
  }
  if(!a.sample || !b.sample || a.sample.length!==b.sample.length) return 0
  const masked=ignoreOwnOverlays(a,b)
  const sa=masked?masked[0]:a.sample, sb=masked?masked[1]:b.sample
  const w=160,h=90
  const left=clamp(Math.floor(region.x*(w-1)/1000),0,w-1)
  const top=clamp(Math.floor(region.y*(h-1)/1000),0,h-1)
  const right=clamp(Math.floor((region.x+region.width)*(w-1)/1000)+1,left+1,w)
  const bottom=clamp(Math.floor((region.y+region.height)*(h-1)/1000)+1,top+1,h)
  let count=0,total=0
  for(let y=top;y<bottom;y++) for(let x=left;x<right;x++) {
    const i=(y*w+x)*4
    total++
    if(Math.abs(sa[i]-sb[i])+Math.abs(sa[i+1]-sb[i+1])+
       Math.abs(sa[i+2]-sb[i+2])>65) count++
  }
  return total ? count/total : 0
}

function localDiff(a,b,p) {
  if(!positioned(p))return 0
  if (a.raw && b.raw) {
    const crop = frame=>{
      const {width:w,height:h}=frame.raw.getSize()
      const width=Math.min(w,Math.round(74*w/frame.bounds.width))
      const height=Math.min(h,Math.round(46*h/frame.bounds.height))
      const x=clamp(Math.round(p.x*(w-1)/1000-width/2),0,w-width)
      const y=clamp(Math.round(p.y*(h-1)/1000-height/2),0,h-height)
      return frame.raw.crop({x,y,width,height}).resize({width:74,height:46}).toBitmap()
    }
    const before=crop(a), after=crop(b)
    // Ignore the known virtual arrow silhouette, not the rest of the target.
    for(const f of [a,b]) for(const r of f.layers??[]) {
      if (r.kind!=='cursor')continue
      const dx=Math.round(r.x-f.bounds.x-p.x*(f.bounds.width-1)/1000+37)
      const dy=Math.round(r.y-f.bounds.y-p.y*(f.bounds.height-1)/1000+23)
      for(let y=Math.max(0,dy);y<Math.min(46,dy+r.height);y++)
        for(let x=Math.max(0,dx);x<Math.min(74,dx+r.width);x++)
          before.writeUInt32LE(after.readUInt32LE((y*74+x)*4),(y*74+x)*4)
    }
    return diff(before,after,65)
  }
  if (!a.sample || !b.sample)return 0
  const masked=ignoreOwnOverlays(a,b)
  const sa=masked?masked[0]:a.sample, sb=masked?masked[1]:b.sample
  const x=Math.round(p.x*159/1000), y=Math.round(p.y*89/1000)
  let peak=0
  for(let row=Math.max(0,y-2);row<=Math.min(89,y+2);row++){
    const start=(160*row+Math.max(0,x-4))*4,end=(160*row+Math.min(160,x+5))*4
    peak=Math.max(peak,diff(sa.subarray(start,end),sb.subarray(start,end)))
  }
  return peak
}

export function changed(a,b,action,candidates=[]) {
  if (!a || !b || a.id!==b.id || a.foreground!==b.foreground ||
      a.bounds.x!==b.bounds.x || a.bounds.y!==b.bounds.y || a.bounds.width!==b.bounds.width || a.bounds.height!==b.bounds.height || a.scaleFactor!==b.scaleFactor) return 'window'
  if (localDiff(a,b,action)>.018 || localDiff(a,b,{x:action?.toX,y:action?.toY})>.018)return 'target'
  // The action point may already be off-target (or come from a stale UIA
  // snapshot). Check the independent candidate bounds too; a small button can
  // move by most of its height without reaching the whole-screen scene limit.
  for(const candidate of candidates??[]) {
    if(regionDiff(a,b,candidate)>.018)return 'target'
  }
  // A positioned action (or a known control candidate) is already checked at
  // its own pixels. Do not let a video playing elsewhere on the desktop veto
  // it forever through a whole-screen threshold. Unanchored keyboard/launch
  // actions keep the global scene check.
  const anchored=positioned(action) || positioned({x:action?.toX,y:action?.toY}) ||
    (candidates??[]).some(region=>normalizeRegion(region))
  if(!anchored && maskedDiff(a,b,135)>.24)return 'scene'
  return ''
}

function maskedDiff(a,b,threshold=80) {
  const masked=ignoreOwnOverlays(a,b)
  if(!masked)return 0
  return diff(masked[0],masked[1],threshold)
}

// Evidence for a dispatched action, split into what was actually observed and
// where. "scene" means only unrelated/global pixels changed; it is useful
// context for the model but is not proof that a click hit its intended control.
export function screenEvidence(before, after, action, { candidates=[] }={}) {
  if(!before || !after)return {effect:'unknown',scope:'unknown'}
  const foregroundChanged=before.foreground && after.foreground && before.foreground!==after.foreground
  const idChanged=(before.id!==undefined || after.id!==undefined) && before.id!==after.id
  const scaleChanged=before.scaleFactor!==undefined && after.scaleFactor!==undefined && before.scaleFactor!==after.scaleFactor
  const boundsChanged=before.bounds && after.bounds && ['x','y','width','height'].some(k=>before.bounds[k]!==after.bounds[k])
  if(foregroundChanged || idChanged || scaleChanged || boundsChanged)return {effect:'changed',scope:'window'}
  const sampled=before.sample && after.sample && before.sample.length===after.sample.length
  if(!sampled) {
    if(before.image!==undefined && after.image!==undefined && before.image===after.image)return {effect:'unchanged',scope:'none'}
    return {effect:'unknown',scope:'unknown'}
  }
  if(before.image!==undefined && after.image!==undefined && before.image===after.image)return {effect:'unchanged',scope:'none'}
  const regions=(candidates??[]).map(normalizeRegion).filter(Boolean)
  const pointChanged=localDiff(before,after,action)>.018 ||
    localDiff(before,after,{x:action?.toX,y:action?.toY})>.018
  const candidateChanged=regions.some(region=>regionDiff(before,after,region)>.018)
  // A known target region is stronger than the click point: hitting/highlighting
  // a different button is not evidence that the intended control reacted.
  const target=action?.name==='click' && regions.length ? candidateChanged : pointChanged || candidateChanged
  if(target)return {effect:'changed',scope:'target'}
  const coarse=screenEffect(before,after,action)
  if(coarse==='unknown')return {effect:'unknown',scope:'unknown'}
  if(coarse==='changed')return {effect:'changed',scope:'scene'}
  return {effect:'unchanged',scope:'none'}
}

export class VisualObserver {
  constructor({read,signal,trace=()=>{},onSpeech=()=>{}}) {
    Object.assign(this,{read,signal,trace,onSpeech})
    this.stage='speech'
    this.history=[]
    this.running=false
    this.nextSpeech=0
    this.counts={}
    signal?.addEventListener('abort',()=>this.stop(),{once:true})
  }
  check(){
    this.signal?.throwIfAborted()
    if(this.stopped)throw Error('Observation stopped')
  }
  start(){
    this.check()
    if(this.running)return
    this.running=true
    this.tick()
  }
  set(stage){
    if(this.stage===stage || this.stopped)return
    this.stage=stage
    if(this.timer){clearTimeout(this.timer); this.timer=null; this.tick()}
  }
  async tick(){
    this.timer=null
    const start=performance.now()
    try{
      const f=await this.take()
      if(this.stage==='speech' && Date.now()>=this.nextSpeech){
        this.nextSpeech=Date.now()+900
        this.onSpeech(encodeObservation(f))
      }
    }catch{
      if (!this.stopped)this.trace({type:'capture_missed',stage:this.stage})
    }
    if(!this.stopped && !this.settling)this.timer=setTimeout(()=>this.tick(),Math.max(1,1000/rates[this.stage]-(performance.now()-start)))
  }
  stop(){
    if(this.stopped)return
    this.stopped=true
    clearTimeout(this.timer)
    this.latest=null
    this.history=[]
    this.trace({type:'observation_stop',samples:this.counts})
  }
  async take(force=false){
    this.check()
    if(force && this.pending) {
      try { await this.pending } catch {}
      this.check()
    }
    if(!this.pending){
      const stage=this.stage
      this.pending=this.read().then(f=>{
        this.check()
        this.latest=f
        this.counts[stage]=(this.counts[stage]||0)+1
        this.history.push({time:f.time,frame_id:f.frame_id,sample:f.sample})
        while(this.history.length>6 || f.time-this.history[0].time>1200)this.history.shift()
        return f
      }).finally(()=>{this.pending=null})
    }
    return this.pending
  }
  async guard(frame,action,options={}){
    const force=options===true || options?.force===true
    const regions=(options && typeof options==='object' ? options.candidates??options.regions??[] : [])
      .map(normalizeRegion).filter(Boolean)
    const now=(!force && this.latest && this.latest.frame_id>frame.frame_id && Date.now()-this.latest.time<90)?this.latest:await this.take(force)
    this.check()
    const end={x:action.toX,y:action.toY}
    const covered=[...new Set([...covers(now,action),...covers(now,end),...regions.flatMap(r=>regionCovered(now,r))])]
    const result=covered.some(k=>k==='checklist'||k==='panel')?'overlay':changed(frame,now,action,regions)
    const changedRegion=result==='target'?regions.find(region=>regionDiff(frame,now,region)>.018):null
    this.trace({type:'frame_check',frame_id:frame.frame_id,current:now.frame_id,reason:result||'stable',covered,candidates:regions.length})
    if(result)throw Object.assign(Error('Scene changed'),{code:'STALE_FRAME',reason:result,...(changedRegion?{region:changedRegion}:{})})
    return now
  }
  async settle(before,point,{wait=0,immediate=false}={}){
    this.check()
    this.settling=true
    clearTimeout(this.timer)
    this.timer=null
    this.stage='loading'
    const start=Date.now()
    const limit=wait||900
    let last, stable=0, seen=false
    try{
      for(;;){
        const sampleStart=Date.now()
        const now=await this.take(!last)
        this.check()
        const elapsed=Date.now()-start
        const differs=(a,b)=> !a || a.foreground!==b.foreground || a.id!==b.id ||
          (positioned(point) ? localDiff(a,b,point)>.025 : maskedDiff(a,b)>.001)
        if (differs(before,now) || (!wait && maskedDiff(before,now)>.003))seen=true
        stable=last && !differs(last,now) && (wait || maskedDiff(last,now)<.006) ? stable+1 : 0
        const pointing=now.layers?.some(r=>r.kind==='cursor')
        if(immediate || elapsed>=limit || (!pointing && stable && (seen || (!wait && elapsed>=480)) && elapsed>=145)){
          this.trace({type:'settled',frame_id:now.frame_id,ms:elapsed,stable:!!stable,changed:seen})
          return {...now,observedChange:seen}
        }
        last=now
        await delay(Math.max(1,1000/rates.loading-(Date.now()-sampleStart)),null,{signal:this.signal})
      }
    }finally{
      this.stage='thinking'
      this.settling=false
      if(this.running && !this.stopped)this.timer=setTimeout(()=>this.tick(),1000/rates.thinking)
    }
  }
}
