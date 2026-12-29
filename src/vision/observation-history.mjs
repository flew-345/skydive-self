import {createHash} from 'node:crypto'

// Keep only measurements of requested reads. No pixels, model text, titles
// or window handles leave this object. Equal encodings do not imply identity.
const fingerprint=image=>createHash('sha256').update(image).digest('base64url')
const valid=n=>Number.isFinite(n)&&n>=0&&n<=1000
const clock=f=>f.visualTime??f.time
function scope(f,revision){
  const b=f?.bounds
  if(f?.id==null||!f.foreground||!Number.isSafeInteger(f.frameId)||
    !Number.isSafeInteger(f.visualGeneration)||!Number.isFinite(clock(f))||
    !Number.isSafeInteger(revision))return
  return [revision,f.id,f.foreground,f.visualGeneration,b?.x,b?.y,b?.width,b?.height,f.scaleFactor]
}
const matches=(a,b)=>!!a&&!!b&&a.every((n,i)=>n===b[i])
function source(request){
  if(request==null||request==='')return 'focus'
  if(['same','reference','speech'].includes(request))return request
  if(typeof request==='string'&&/^event(?:[1-9]\d{0,14})?$/.test(request))return request
  if(typeof request==='number'&&Number.isFinite(request))return request
  if(typeof request==='string'&&/^\d{1,2}(?:\.\d{1,4})?$/.test(request))return Number(request)
  return 'unknown'
}

export class ObservationHistory {
  #scope
  #pending
  #entries=[]
  clear(){
    this.#scope=this.#pending=undefined
    this.#entries=[]
  }
  // Called after a same-surface read (also after a deferred rotation read).
  // Do not count a prepared image until the outbound packet includes it.
  prepare(frame,revision,request,point,{past,result}){
    this.#pending=undefined
    const key=scope(frame,revision)
    if(!key||!result)return
    const kind=source(request)
    const ok=!!(result.ok&&past?.image)
    const rect=ok&&kind==='focus'&&past.rect?.length===4&&past.rect.every(valid)?past.rect.slice():undefined
    const aim=valid(point?.x)&&valid(point?.y)?[Math.round(point.x),Math.round(point.y)]:undefined
    const photo=ok?fingerprint(past.image):undefined
    const old=ok&&kind!=='focus'
    this.#pending={key,frame:frame.frameId,at:clock(frame),kind,ok,aim,rect,photo,
      readFrame:old?past.frameId:undefined,age:old?result.ageMs:undefined,
      offset:old?result.offsetMs:undefined}
  }
  // A connection reset may retain earlier reads. A surface or instruction
  // change must not carry them to a different user intent.
  project(frame,revision,images,requestId){
    const p=this.#pending
    this.#pending=undefined
    const key=scope(frame,revision)
    if(!key){this.clear();return}
    const now=clock(frame)
    if(!matches(key,this.#scope)||this.#entries.at(-1)?.at>now)this.#entries=[]
    this.#scope=key
    if(p&&matches(key,p.key)&&p.frame===frame.frameId&&images?.length&&images.at(-1)===frame.image){
      const full=fingerprint(images.at(-1))
      const shared=p.ok&&p.kind!=='focus'&&p.photo===full&&images.length===1
      const attached=shared||p.ok&&images.slice(0,-1).some(image=>fingerprint(image)===p.photo)
      const entry={requestId,at:p.at,frame:p.frame,kind:p.kind,aim:p.aim,
        status:attached?'attached':p.ok?'not_attached':'unavailable'}
      if(shared)entry.sameAsScreen=true
      if(attached){
        if(p.rect){
          entry.rect=p.rect
          const prior=this.#entries.findLast(t=>t.rect?.every((v,i)=>v===p.rect[i]))
          if(prior){
            entry.comparedTo=prior.requestId
            entry.sameCrop=prior.photo===p.photo
            entry.sameScreen=prior.full===full
          }
        }else if(Number.isSafeInteger(p.readFrame)){
          entry.readFrame=p.readFrame
          entry.readAgeMs=p.age
          entry.offsetMs=p.offset
        }
      }
      this.#entries.push({...entry,photo:attached?p.photo:undefined,full})
      if(this.#entries.length>16)this.#entries.shift()
    }
    if(!this.#entries.length)return
    // Compact older requests into one row per crop or source, preserving
    // the number of changes, including changes which were later reversed.
    const groups=new Map()
    for(const e of this.#entries){
      const id=JSON.stringify([e.kind,e.rect??e.aim,e.readFrame,e.status])
      const g=groups.get(id)??{count:0}
      g.count++
      if(e.sameCrop===false)g.cropChanges=(g.cropChanges??0)+1
      if(e.sameScreen===false)g.screenChanges=(g.screenChanges??0)+1
      const {at,photo,full,...facts}=e
      g.last={...facts,elapsedMs:Math.max(0,Math.round(now-at))}
      groups.delete(id)
      groups.set(id,g)
    }
    return {revision,reads:this.#entries.length,regions:groups.size,
      recent:[...groups.values()].slice(-4).map(({last,...stats})=>({...last,...stats}))}
  }
}
