// Playback is deliberately separate from executable desktop frames. A sample
// has no input coordinates, raw frame, or closure that retains a full capture.
import {encodeFrame,encodeJpeg} from '../vision/frame.mjs'
import {archiveMs,lookbackMs} from '../agent/history-window.mjs'

const MiB=1024*1024
const onsetTolerance=800
const queryTolerance=450
// Beyond a minute only the task's one compressed preview may survive.
// Its bytes remain charged even after the ordinary ring evicts the sample.
const fullSpeechLifetime=60000

function sameSurface(a,b){
  return !!a && !!b && a.id===b.id && a.foreground===b.foreground &&
    a.scaleFactor===b.scaleFactor && a.x===b.x && a.y===b.y && a.width===b.width && a.height===b.height
}
function surface(frame){
  return {id:frame.id,foreground:frame.foreground,scaleFactor:frame.scaleFactor,
    x:frame.bounds.x,y:frame.bounds.y,width:frame.bounds.width,height:frame.bounds.height}
}
function nearest(samples,time,latest=Infinity){
  let best
  for(const s of samples){
    if(s.at>latest)break
    if(!best || Math.abs(s.at-time)<Math.abs(best.at-time))best=s
  }
  return best
}
function thumbnail(raw,maxWidth=480,maxHeight=320){
  const {width,height}=raw.getSize()
  const scale=Math.min(1,maxWidth/width,maxHeight/height)
  // Always detach even a small image from its source.
  return raw.resize({width:Math.max(1,Math.round(width*scale)),
    height:Math.max(1,Math.round(height*scale)),quality:'good'})
}

export class VisualMemory {
  // At most one already encoded full screen. Never retain a frame or its
  // native bitmap. Keep it private, even when the preview transfers on edit.
  #speechJPEG
  keepSpeechImage(frame){
    const mark=this.marker
    if(!mark || frame.frameId!==mark.frameId || frame.visualGeneration!==this.generation ||
       !sameSurface(surface(frame),this.scope) || !this.scope?.foreground)return
    const image=frame.image
    if(typeof image!=='string'||!image)return
    const bytes=Buffer.byteLength(image,'utf8')
    if(bytes>260*1024 || this.used+bytes>this.budget)return
    this.#speechJPEG={image,bytes,mark}
  }
  constructor({budget=40*MiB,maxAge=archiveMs,packed=false,maxFrames=packed?242:96,preview=thumbnail}={}){
    Object.assign(this,{budget,maxAge,maxFrames,preview,packed})
    this.samples=[]
    this.hot=[]
    this.generation=0
    this.clear()
  }
  clear(){
    this.#speechJPEG=undefined
    this.samples.length=0
    this.hot.length=0
    this.hotBytes=0
    this.bytes=0
    this.scope=this.onset=this.marker=this.lastSampleId=undefined
    this.generation++
  }
  // The only permitted transfer is a confirmed voice edit during the same
  // task. The receiving feed must first see the same foreground itself.
  start(at,edit){
    this.clear()
    if(edit && edit.sample.bytes<=this.budget){
      this.scope=edit.scope
      this.onset=edit.at
      this.marker=edit.sample
    }else if(Number.isFinite(at))this.onset=at
  }
  editAt(at){
    if(!this.scope?.foreground || !Number.isFinite(at))return
    const sample=nearest(this.samples,at)
    if(sample && Math.abs(sample.at-at)<=onsetTolerance)
      return {scope:this.scope,at,sample}
  }
  get used(){
    return this.bytes+this.hotBytes+(this.#speechJPEG?.bytes??0)+(this.marker&&!this.samples.includes(this.marker)?this.marker.bytes:0)
  }
  trim(at){
    if(at-this.onset>fullSpeechLifetime){
      this.#speechJPEG=undefined
      if(!this.marker?.packet)this.marker=this.onset=undefined
    }
    if(this.#speechJPEG && (this.#speechJPEG.mark!==this.marker || this.used>this.budget))
      this.#speechJPEG=undefined
    while(this.samples.length && at-this.samples[0].at>this.maxAge)
      this.bytes-=this.samples.shift().bytes
    // Drop redundant motion copies first. Only the encoded whole-screen
    // sample can become the speech anchor or move to a corrected request.
    while(this.hot.length&&(at-this.hot[0].at>=Math.min(this.maxAge,800)||
      this.used>this.budget||this.hot.length>16))
      this.hotBytes-=this.hot.shift().bytes
    // Thin the densest older intervals first. Keep recent motion at source
    // cadence where possible and reserve space for the utterance anchor.
    while(this.samples.length && (this.used>this.budget || this.samples.length>this.maxFrames)){
      let remove=0,best=Infinity
      for(let i=1;i<this.samples.length-1;i++){
        const item=this.samples[i]
        if(item===this.marker)continue
        const span=this.samples[i+1].at-this.samples[i-1].at
        const cost=span*(at-item.at<1500?4:1)
        if(cost<best){remove=i;best=cost}
      }
      this.bytes-=this.samples.splice(remove,1)[0].bytes
    }
  }
  remember(frame){
    const scope=surface(frame)
    const at=frame.visualTime??frame.time
    if(this.scope && (!sameSurface(scope,this.scope)||this.samples.at(-1)?.at>at))this.clear()
    this.scope=scope
    this.trim(at)
    if(!scope.foreground || !this.maxFrames || this.budget<=0)return
    // An unsuccessful preview breaks the chain. Trimming must never turn
    // two observations separated by dropped samples into an adjacent pair.
    const prior=this.samples.at(-1)
    const previousId=prior?.frameId===this.lastSampleId?this.lastSampleId:undefined
    this.lastSampleId=undefined
    const src=frame.preview??frame.raw
    if(!src?.resize)return
    const archive=this.packed?(frame.preview??thumbnail(src,720,480)):null
    const image=archive??this.preview(src)
    if(image.isEmpty())return
    const packet=archive?encodeJpeg(archive):null
    const {width,height}=image.getSize()
    const bytes=packet?.length??width*height*4
    if(!bytes||bytes>this.budget)return
    const sample={at,frameId:frame.frameId,bytes,previousId,change:frame.change}
    this.lastSampleId=frame.frameId
    Object.defineProperty(sample,packet?'packet':'image',{value:packet??image})
    this.samples.push(sample)
    this.bytes+=bytes
    const delta=Math.abs(at-this.onset)
    if(delta<=onsetTolerance && (!this.marker||delta<Math.abs(this.marker.at-this.onset)))
      this.marker=sample
    this.trim(at)
    if(packet){
      const hot=this.preview(archive)
      if(hot.isEmpty())return
      const size=hot.getSize(),bytes=size.width*size.height*4
      const entry={at,frameId:frame.frameId,bytes}
      Object.defineProperty(entry,'image',{value:hot})
      this.hot.push(entry)
      this.hotBytes+=bytes
      this.trim(at)
    }
  }
  stats(){
    return {historyCount:this.samples.length,historyBytes:this.used,
      hotFrames:this.hot.length,hotBytes:this.hotBytes,
      historySpan:this.samples.length?this.samples.at(-1).at-this.samples[0].at:0,
      anchorId:this.marker?.frameId,anchorOffset:this.marker?this.marker.at-this.onset:undefined}
  }
  // Resolve an exact pair lazily. These encoded pixels never enter the
  // action dispatcher. Never span a missing sample, long gap or new scope.
  evidencePair(id,latest,source){
    if(latest?.visualGeneration!==this.generation || !sameSurface(surface(latest),this.scope))return
    const now=latest.visualTime??latest.time
    this.trim(now)
    const index=this.samples.findIndex(s=>s.frameId===id)
    // Never substitute an onset image for an expired event, nor infer
    // adjacent motion across a gap in the rolling archive.
    const isolated=index<0 && source==='speech' && this.marker?.frameId===id
    const anchor=isolated?this.marker:this.samples[index]
    if(!anchor?.packet||anchor.at>now||anchor.frameId>latest.frameId)return
    let after=anchor
    for(let i=index-1;i>=0;i--){
      const before=this.samples[i]
      if(before.frameId!==after.previousId||!before.packet||before.at>=after.at||anchor.at-before.at>600)break
      if(!anchor.packet.equals(before.packet))return {anchor,before}
      after=before
    }
    return {anchor}
  }
  // Relative requests are measured from the image used for the decision, not
  // from the time the cloud response happened to reach the desktop.
  recall(request,reference,current,eventFrame){
    if(!this.scope?.foreground||!reference||!current ||
      !sameSurface(surface(reference),this.scope)||!sameSurface(surface(current),this.scope))return
    const now=current.visualTime??current.time
    this.trim(now)
    const base=reference.visualTime??reference.time
    if(request==='event'){
      // Match the exact referenced image. Never substitute a nearby frame.
      if(!Number.isInteger(eventFrame)||!Number.isFinite(base)||!Number.isFinite(now)||base>now)return
      const selected=this.samples.find(s=>s.frameId===eventFrame)
      if(!selected||selected.at>base||now-selected.at>this.maxAge)return
      return {image:selected.packet?selected.packet.toString('base64'):encodeFrame(selected.image),
        frameId:selected.frameId,ageMs:now-selected.at,offsetMs:0,source:'event'}
    }
    const speech=request==='speech'
    const seconds=typeof request==='number'?request:
      typeof request==='string'&&/^\d+(?:\.\d+)?$/.test(request)?Number(request):NaN
    if(!speech&&(!Number.isFinite(seconds)||seconds<0||seconds*1000>Math.min(lookbackMs,this.maxAge)))return
    const at=speech?this.onset:base-Math.round(seconds*1000)
    if(!Number.isFinite(base)||!Number.isFinite(now)||base>now||!Number.isFinite(at)||at>now)return
    const hit=speech?this.marker:nearest(this.samples,at,base)
    if(!hit||hit.at>base||Math.abs(hit.at-at)>(speech?onsetTolerance:queryTolerance))return
    const full=speech && this.#speechJPEG?.mark===hit?this.#speechJPEG.image:undefined
    return {image:full??(hit.packet?hit.packet.toString('base64'):encodeFrame(hit.image)),frameId:hit.frameId,
      ...(full?{full:true}:{}),
      ageMs:now-hit.at,offsetMs:hit.at-at,source:speech?'speech':'history'}
  }
}
