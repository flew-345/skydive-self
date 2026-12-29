import {encodeFrame} from '../vision/frame.mjs'
import {canCompare} from '../vision/comparison.mjs'
export {canCompare} from '../vision/comparison.mjs'
import {iconKind} from '../native/icon-vision.mjs'
import {changedFraction} from '../agent/work-state.mjs'
import {transitionFraction} from './temporal-note.mjs'

// A passive, bounded projection of the same-window memory. No action callbacks,
// new captures, workers or model calls. Keep the live full screen separate.
export function selectContext(feed,owner,{reference,before,current,action,drift,effect,local,grounding}){
  const m=feed.memory
  if(!owner || owner!==feed.owner || !feed.record || !current?.foreground ||
     feed.latest?.visualGeneration!==m.generation ||
     ![reference,before,current].every(f=>f?.visualGeneration===m.generation &&
       f.foreground===current.foreground && f.id===current.id && f.frameId<=current.frameId) ||
     !canCompare(action))return
  const now=current.visualTime??current.time
  const atClick=before.visualTime??before.time
  // When a click lacks local confirmation, compare the same physical crop
  // across delivery. An event thumbnail may already be AFTER the input.
  const bookmark=feed.timeline?.bookmark
  const ids=bookmark?.reference===current.frameId&&bookmark.revision===owner.task?.work?.revision?bookmark.ids:[]
  if(action.name==='click'&&(action.icon||iconKind(action))&&!drift&&!ids.some(id=>id<=before.frameId)&&['coordinates','unavailable','empty','model','partial','nearby','icon'].includes(grounding)
    &&[action.x,action.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1000)
    &&now>=atClick&&now-atClick<=m.maxAge&&before.raw&&current.raw)
    return {kind:'pair'}
  // An event still needs a retained, scoped sample. Do not replace an expired
  // reference with another image, even if it is only one frame away.
  const available=m.samples.filter(s=>s.packet && s.frameId<current.frameId && s.at<=now &&
    now-s.at<=m.maxAge && s.frameId>=reference.frameId)
  const events=available.filter(s=>ids.includes(s.frameId))
  if(drift || events.length){
    const keys=new Set(events.map(s=>s.frameId))
    if(drift){keys.add(reference.frameId);keys.add(before.frameId)}
    const chosen=available.filter(s=>keys.has(s.frameId))
    // A read-only wait can span the second of two transitions. The first
    // pre-change sample may predate this wait. Never widen an input window,
    // displace another event or pick a nearby frame for a missing reference.
    if(action.name==='wait'&&!drift&&ids.length===1&&events.length===1){
      const records=feed.timeline.retained?.(m,current,bookmark.revision)
      if(records?.length===2&&records.every(r=>r.kind==='beforeChange')){
        const [earlier,later]=records
        const first=m.samples.find(s=>s.frameId===earlier.id&&s.at===earlier.at)
        const live=m.samples.find(s=>s.frameId===current.frameId)?.packet
        if(later.id===events[0].frameId&&later.at===events[0].at&&earlier.at<later.at&&
           earlier.id<reference.frameId&&first?.packet&&live&&
           !first.packet.equals(live)&&!first.packet.equals(events[0].packet)){
          chosen.unshift(first)
          keys.add(first.frameId)
        }
      }
    }
    // The end of a measured transient can separate two changes in time.
    // Never displace an event or repeat an identical current preview.
    if(events.length&&chosen.length<4&&bookmark?.ends?.length){
      const live=m.samples.find(s=>s.frameId===current.frameId)?.packet
      for(const id of bookmark.ends){
        if(chosen.length>=4)break
        const sample=available.find(s=>s.frameId===id)
        if(!sample||keys.has(id)||!live||sample.packet.equals(live)||
           chosen.some(s=>s.packet.equals(sample.packet)))continue
        chosen.push(sample)
        keys.add(id)
      }
    }
    // Fill at most two gaps with transitions, preferring different times.
    // Only project pixels. Neither a track nor a rank identifies an object.
    if(drift && chosen.length && chosen.length<4){
      const bridge=available.filter(s=>s.frameId>reference.frameId && s.frameId<before.frameId &&
        s.change>0 && !keys.has(s.frameId))
      while(bridge.length && chosen.length<4){
        const value=s=>Math.min(...chosen.map(f=>Math.abs(f.at-s.at)))*Math.sqrt(s.change)
        const best=bridge.reduce((a,b)=>value(a)>=value(b)?a:b)
        if(!chosen.some(f=>f.packet.equals(best.packet)))chosen.push(best)
        bridge.splice(bridge.indexOf(best),1)
      }
    }
    const frames=[]
    for(const s of chosen.sort((a,b)=>a.frameId-b.frameId)){
      if(!frames.at(-1)?.packet.equals(s.packet))frames.push(s)
    }
    if(frames.length)return {kind:'sequence',frames:frames.length>4?[frames[0],...frames.slice(-3)]:frames}
  }
  if(action.name!=='click'||drift||![action.x,action.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1000))return
  if(effect!=='changed' && local!=='changed')return {kind:'detail'}
  // Do not foreground a stale local crop after a broad change. Keep the
  // contact receipt, current full screen, explicit recall and paired views.
  if(changedFraction(before,current)>transitionFraction)return
  const at=before.visualTime??before.time
  if(['coordinates','unavailable','empty','model','partial','nearby'].includes(grounding) && before.raw &&
     at<=now && now-at<=m.maxAge)return {kind:'landing'}
}

function strip(native,images){
  const gap=6
  if(images.length>2){
    const rows=[strip(native,images.slice(0,2)),strip(native,images.slice(2))]
    const [a,b]=rows.map(r=>r.getSize())
    const width=Math.max(a.width,b.width),height=a.height+gap+b.height
    if(width*height>1500000)return
    const dst=matte(width,height)
    paste(rows[0],dst,width,0,0)
    paste(rows[1],dst,width,0,a.height+gap)
    return native.createFromBitmap(dst,{width,height})
  }
  const dims=images.map(i=>i.getSize())
  const width=dims.reduce((n,s)=>n+s.width,0)+(images.length-1)*gap
  const height=Math.max(...dims.map(s=>s.height))
  if(width*height>1200000 || width<1 || height<1)return
  const dst=Buffer.alloc(width*height*4,100)
  for(let i=3;i<dst.length;i+=4)dst[i]=255
  let left=0
  for(const [i,image] of images.entries()){
    const d=dims[i],pixels=image.toBitmap()
    if(pixels.length!==d.width*d.height*4)return
    for(let y=0;y<d.height;y++)pixels.copy(dst,(y*width+left)*4,y*d.width*4,(y+1)*d.width*4)
    left+=d.width
  }
  return native.createFromBitmap(dst,{width,height})
}
function matte(width,height){
  const dst=Buffer.alloc(width*height*4)
  dst.fill(Buffer.from([60,60,60,255]))
  return dst
}
function paste(img,dst,stride,x,y){
  const {width,height}=img.getSize(),bytes=img.toBitmap()
  if(bytes.length!==width*height*4)throw Error('bitmap shape')
  for(let j=0;j<height;j++)bytes.copy(dst,((j+y)*stride+x)*4,j*width*4,(j+1)*width*4)
}

// On tested Flash sessions mixed dimensions correlated with loss of the
// current view. Adapt the optional image to the actual encoded live JPEG.
// Never shrink the live image to accommodate history or distort aspect ratios.
export function alignVisual(native,encoded,latest){
  const decode=s=>native.createFromBuffer(Buffer.from(s,'base64'))
  const old=decode(encoded),d=old.getSize()
  const {width,height}=decode(latest).getSize()
  if(!width||!height||!d.width||!d.height||width*height>2097152)return
  if(d.width===width&&d.height===height&&Buffer.byteLength(encoded,'base64')<=190*1024)return encoded
  const scale=Math.min(width/d.width,height/d.height)
  const w=Math.max(1,Math.round(d.width*scale)),h=Math.max(1,Math.round(d.height*scale))
  let view=old.resize({width:w,height:h,quality:'best'})
  if(w!==width||h!==height){
    const dst=matte(width,height)
    paste(view,dst,width,Math.floor((width-w)/2),Math.floor((height-h)/2))
    view=native.createFromBitmap(dst,{width,height})
  }
  for(const q of [82,68,50,34,22]){
    const bytes=view.toJPEG(q)
    if(bytes.length && bytes.length<=190*1024)return bytes.toString('base64')
  }
}
function detail(native,frame,point){
  const raw=frame.raw
  const size=raw.getSize(),scale=size.width/frame.bounds.width
  const w=Math.min(size.width,Math.round(250*scale)),h=Math.min(size.height,Math.round(108*scale))
  const x=Math.round((size.width-1)*point.x/1000),y=Math.round((size.height-1)*point.y/1000)
  const l=Math.min(size.width-w,Math.max(0,x-Math.floor(w/2)))
  const t=Math.min(size.height-h,Math.max(0,y-Math.floor(h/2)))
  const width=500,height=216
  const clean=raw.crop({x:l,y:t,width:w,height:h}).resize({width,height,quality:'best'})
  const b=Buffer.from(clean.toBitmap())
  const px=Math.round((x-l+.5)*width/w-.5),py=Math.round((y-t+.5)*height/h-.5)
  // Never paint the original, nor cover the center of a tiny glyph.
  for(let i=-14;i<=14;i++)for(let j=-14;j<=14;j++){
    const d=Math.hypot(i,j),u=px+i,v=py+j
    if(d<9||d>13||u<0||u>=width||v<0||v>=height)continue
    b.writeUInt32LE(d<10||d>12?0xff111111:0xffff33a0,(v*width+u)*4)
  }
  return strip(native,[clean,native.createFromBitmap(b,{width,height})])
}

// Stack equal crops vertically so labels, neighbours and active styling
// stay aligned. Four small ticks leave the actual contact pixels untouched.
export function pairedDetail(native,before,current,point){
  const old=before.raw,live=current.raw
  const {width:w,height:h}=old.getSize(),size=live.getSize()
  if(size.width!==w||size.height!==h||w<1||h<1)return
  const scale=w/before.bounds.width
  const width=Math.min(w,Math.round(560*scale)),height=Math.min(h,Math.round(136*scale))
  const px=Math.round((w-1)*point.x/1000),py=Math.round((h-1)*point.y/1000)
  const x=Math.max(0,Math.min(w-width,px-Math.floor(width/2)))
  const y=Math.max(0,Math.min(h-height,py-Math.floor(height/2)))
  const region={x,y,width,height}
  const W=1120,H=Math.round(height*W/width)
  if(!H||H>480)return
  const buf=matte(W,H*2+8)
  for(const [source,row] of [[old,0],[live,H+8]]){
    const img=source.crop(region).resize({width:W,height:H,quality:'best'})
    paste(img,buf,W,0,row)
  }
  const cx=Math.round((px-x+.5)*W/width-.5),cy=Math.round((py-y+.5)*H/height-.5)
  for(const axis of [0,1])for(const sign of [-1,1])for(let d=17;d<=30;d++)for(let i=-2;i<=2;i++){
    const u=cx+(axis?i:d*sign),v=cy+(axis?d*sign:i)
    if(u>=0&&u<W&&v>=0&&v<H)buf.writeUInt32LE(Math.abs(i)===2?0xff141414:0xffff2699,4*(v*W+u))
  }
  return native.createFromBitmap(buf,{width:W,height:H*2+8})
}

export function visualContext(native,feed,owner,data){
  const pick=selectContext(feed,owner,data)
  if(!pick)return
  const {kind,frames}=pick
  const {action,current}=data
  let summary,img
  if(kind==='pair'){
    img=pairedDetail(native,data.before,current,action)
    summary='第一张是同一区域的局部对照。上栏点击前，下栏点击后，粉色刻度标记落点。'
  }else if(kind==='detail'||kind==='landing'){
    const frame=kind==='landing'?data.before:current
    img=detail(native,frame,action)
    summary=(kind==='landing'?'第一张是点击前可用样本。':'第一张是点击后样本。')+
      '左侧为原始局部，右侧是同一局部的副本，粉圈标记点击位置。'
  }else{
    const decoded=frames.map(s=>native.createFromBuffer(s.packet))
    const width=frames.length>1?Math.min(640,...decoded.map(img=>{
      const d=img.getSize()
      return Math.max(1,Math.floor(480*d.width/d.height))
    })):620
    img=strip(native,decoded.map(img=>img.resize({width,quality:'good'})))
    const times=frames.map(s=>(current.visualTime??current.time)-s.at)
    summary='第一张按时间从左到右、从上到下展示历史全屏，距今约 '+times.join('、')+' 毫秒。'
  }
  if(!img)return
  const image=encodeFrame(img)
  return {kind,image,frameIds:frames?.map(s=>s.frameId),count:kind==='pair'?2:frames?.length??1,previousId:['pair','landing'].includes(kind)?data.before.frameId:frames?.[0].frameId,
    instruction:summary+'最后一张是当前全屏。'}
}
