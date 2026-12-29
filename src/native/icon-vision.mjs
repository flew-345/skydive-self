import {createRequire} from 'node:module'
import {patch,eligible,sameDisplay,outlines} from './control-vision.mjs'
import {isTrack} from './uia.mjs'

let model
const patterns={
  play:/^(播放|继续播放|play|▶️?)$/i, pause:/^(暂停|暂停播放|pause|⏸️?)$/i,
  back:/^(后退|返回|上一页|向左|左箭头|back|previous|‹|<)$/i,
  forward:/^(前进|下一页|向右|右箭头|forward|next|›|>)$/i,
  cross:/^(关闭|close|[×✕✖❌x]️?)$/i
}
export function iconKind(a){
  if(a.name!=='click'||!Number.isFinite(a.x)||!Number.isFinite(a.y)||
    (a.count??1)!==1||(a.button??'left')!=='left'||isTrack(a)||(!a.target&&!a.icon))return
  const label=(a.target??'').trim().replace(/(?:按钮|图标| button| icon)$/i,'')
  // Only use a shape cue at the end of a descriptive control label.
  const suffix=/(?:关闭|叉号|叉形|[×✕✖❌]|\bclose|\bcross)$/i.test(label)
  const kind=Object.keys(patterns).find(k=>patterns[k].test(label)) ||
    (suffix && eligible(a,'coordinates') ? 'cross' : undefined)
  if(a.icon && kind && a.icon!==kind)return
  if(kind==='cross')return kind
  return eligible(a,'coordinates') ? kind || a.icon : undefined
}

function classify(v){
  model??=createRequire(import.meta.url)('./icon-weights.json')
  for(const [weights,bias] of model.layers){
    const next=new Float32Array(bias.length)
    for(let j=0;j<bias.length;j++){
      const row=weights[j]
      let n=bias[j]
      for(let i=0;i<v.length;i++)n+=row[i]*v[i]
      next[j]=bias.length===model.labels.length?n:Math.max(n,0)
    }
    v=next
  }
  const peak=Math.max(...v)
  let sum=0
  for(const x of v)sum+=Math.exp(x-peak)
  return {label:model.labels[v.indexOf(peak)],score:1/sum}
}

// Eight-connected components of a bounded local contrast mask. Ignore clipped
// marks and dense text. Only a matched pair of isolated bars can form pause.
function components(p,stats,radius){
  const {width:w,height:h,data,scale:s}=p
  const luma=new Uint8Array(w*h),hist=new Uint16Array(256)
  for(let i=0;i<luma.length;i++)hist[luma[i]=(data[i*4]*29+data[i*4+1]*150+data[i*4+2]*77)>>8]++
  const bg=hist.indexOf(Math.max(...hist))
  const mask=luma.map(n=>Math.abs(n-bg)>=48?1:0)
  const seen=new Uint8Array(w*h),queue=new Int32Array(w*h),parts=[]
  for(let i=0;i<mask.length;i++){
    if(!mask[i]||seen[i])continue
    let end=1,l=w,t=h,r=0,b=0
    queue[0]=i;seen[i]=1
    for(let k=0;k<end;k++){
      const idx=queue[k],x=idx%w,y=Math.floor(idx/w)
      l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y)
      for(let v=Math.max(0,y-1);v<=Math.min(h-1,y+1);v++)
        for(let u=Math.max(0,x-1);u<=Math.min(w-1,x+1);u++){
          const j=v*w+u
          if(mask[j]&&!seen[j]){seen[j]=1;queue[end++]=j}
        }
    }
    if(l&&t&&r<w-1&&b<h-1&&end>=6*s*s&&b-t+1>=6*s&&b-t+1<=30*s&&r-l+1<=30*s)
      parts.push({l,t,r,b})
    if(parts.length>10)return []
  }
  const boxes=[]
  for(const a of parts){
    const height=a.b-a.t+1
    if(a.r-a.l+1>=height*.38)boxes.push(a)
    else for(const c of parts){
      if(c.l>a.r+1&&c.l-a.r<=height*.75&&c.r-c.l+1<height*.38&&
        Math.abs(a.t-c.t)<=s&&Math.abs(a.b-c.b)<=s)boxes.push({...a,r:c.r,bars:true})
    }
  }
  const hits=[]
  for(const box of boxes){
    const {l,r,t,b}=box,bw=r-l+1,bh=b-t+1
    const dx=(r+l)/2+p.x-p.cx,dy=(b+t)/2+p.y-p.cy
    if(bw/bh<.38||bw/bh>1.35||Math.hypot(dx,dy)>radius*s)continue
    const v=new Uint8Array(256)
    for(let i=0;i<256;i++){
      const u=l+Math.floor((i%16+.5)*bw/16),y=t+Math.floor((Math.floor(i/16)+.5)*bh/16)
      v[i]=mask[y*w+u]
    }
    const {label,score}=classify(v)
    stats.count++
    if(score>(stats.score??-1))Object.assign(stats,{label,score})
    if(label==='other'||score<.97||!!box.bars!==(label==='pause'))continue
    hits.push({mask:v,label,score,dx,dy,bw,bh,scale:s,x:(p.cx+dx)*1000/(p.w-1),y:(p.cy+dy)*1000/(p.h-1)})
  }
  return hits
}
// The ordinary classifier stretches a component to 16x16. A distant retry
// must also survive preserving its aspect ratio. A narrow letter can resemble
// a different symbol after stretching. This never selects an action itself.
function shapeAgreement(hit){
  if(hit.bw===hit.bh)return hit.score
  const side=Math.max(hit.bw,hit.bh)
  const normalized=new Uint8Array(256)
  for(let i=0;i<256;i++){
    const x=Math.floor(8+(i%16-7.5)*side/hit.bw)
    const y=Math.floor(8+(Math.floor(i/16)-7.5)*side/hit.bh)
    if(x>=0&&y>=0&&x<16&&y<16)normalized[i]=hit.mask[y*16+x]
  }
  const vote=classify(normalized)
  return vote.label===hit.label?vote.score:0
}
export function detectIcon(frame,a,kind,stats={count:0},retry=false){
  try{
    const p=patch(frame,a,36)
    if(!p)return {status:'missing'}
    const hits=components(p,stats,retry?26:16)
    if(hits.length>1)return {status:'ambiguous',hits}
    const hit=hits[0]
    if(!hit)return {status:'none'}
    const distance=Math.hypot(hit.dx,hit.dy)/p.scale
    // The region beyond 16 logical pixels is only for detecting competitors.
    if(distance>10){
      if(retry && distance<=16 && hit.label===kind && hit.score>=.99){
        const shapeScore=shapeAgreement(hit)
        if(shapeScore>=.99)return {status:'match',hit,refined:true,distance,shapeScore}
        return {status:'none',prediction:hit.label,score:hit.score,distance,shapeScore}
      }
      return {status:'none',prediction:hit.label,score:hit.score,distance}
    }
    return hit.label===kind?{status:'match',hit}:{status:'conflict',prediction:hit.label,score:hit.score}
  }catch{return {status:'unavailable'}}
}

// For an unchanged miss only. Use the wider competitor search on both
// observations, never expand the first click or turn a reading into input.
export function nearbyMark(before,after,action){
  try{
    const kind=iconKind(action)
    if(!kind || !before.foreground || !Number.isInteger(before.visualGeneration) ||
       before.visualGeneration!==after.visualGeneration || !sameDisplay(before,after) ||
       !(after.frameId>before.frameId) || !eligible(action,'coordinates'))return
    const read=f=>detectIcon(f,action,kind,{count:0},true)
    const b=read(after)
    if(!b.refined)return
    const a=read(before)
    if(!a.refined || !sameMark(a.hit,b.hit))return
    return {label:kind,x:b.hit.x,y:b.hit.y,bw:b.hit.bw,bh:b.hit.bh,scale:b.hit.scale,
      distance:b.distance,mask:b.hit.mask}
  }catch{return}
}

function sameMark(a,b){
  if(!a||!b||a.label!==b.label||a.scale!==b.scale||a.bw!==b.bw||a.bh!==b.bh)return false
  if(a.x!==b.x||a.y!==b.y||!a.mask||a.mask.length!==b.mask?.length)return false
  let changed=0
  for(let i=0;i<a.mask.length;i++)if(a.mask[i]!==b.mask[i])changed++
  return changed<=a.mask.length*.05
}

export function verifyIcon(before,after,proposal,action){
  if(!sameDisplay(before,after))return false
  const kind=iconKind(proposal)
  if(!kind||kind==='cross')return false
  const a=detectIcon(before,proposal,kind).hit,b=detectIcon(after,proposal,kind).hit
  if(!a||!b)return false
  // Compare only the candidate's shape, not unrelated scene/hover colours.
  let changed=0
  for(let i=0;i<a.mask.length;i++)changed+=a.mask[i]!==b.mask[i]?1:0
  return changed<=a.mask.length*.18 && a.scale===b.scale && a.x===action.x && a.y===action.y &&
    ['dx','dy','bw','bh'].every(k=>Math.abs(a[k]-b[k])<=1.5*a.scale)
}

// Compare actual candidate points, never average across different controls.
// Distances are in desktop logical pixels. Scores rank evidence; they are not probabilities.
export function choosePoint(action,frame,system,kind,icon,boxes=[],log=()=>{}){
  const {width,height}=frame.bounds
  const distance=(a,b)=>Math.hypot((a.x-b.x)*(width-1)/1000,(a.y-b.y)*(height-1)/1000)
  const inside=(p,b)=>p.x>=b.left&&p.x<=b.right&&p.y>=b.top&&p.y<=b.bottom
  const options=[]
  const ui=['label','nearby'].includes(system.via)?system.action:null
  const hits=(icon?.hits??(icon?.hit?[icon.hit]:[]))
    .filter(h=>h.label===kind && h.score>=.97 &&
      (distance(h,action)<=10 || (icon.refined && !ui && !boxes.some(b=>b.canSnap&&!inside(h,b)))))
  // A far-away label match cannot steal a click on a local icon.
  if(ui && distance(ui,action)<=32)options.push({point:ui,via:system.via,base:system.via==='label'?7:3})
  for(const h of hits)options.push({point:h,via:'icon',base:5+h.score})
  for(const b of boxes)if(b.canSnap)options.push({point:b,via:'cv',base:b.margin>=0?4:3})
  for(const c of options){
    const p=c.point
    const box=boxes.find(b=>inside(p,b))
    const shape=c.via!=='cv'&&!!box
    const glyph=c.via!=='icon'&&hits.some(h=>distance(h,p)<=3 || (box&&inside(h,box)))
    const label=c.point!==ui&&ui&&(distance(ui,p)<=3 || (box&&inside(ui,box)))
    c.evidence={shape,glyph,labelSupport:!!label}
    c.support=Number(shape)+Number(glyph)+Number(!!label)
    c.score=c.base+c.support*4-Math.min(4,distance(action,p)*.16)
  }
  options.sort((a,b)=>b.score-a.score)
  const best=options[0]
  const rival=best && options.find(c=>distance(c.point,best.point)>3 &&
    !boxes.some(b=>inside(c.point,b)&&inside(best.point,b)))
  const tie=rival && best.score-rival.score<1.25
  const ambiguousBox=best?.via==='cv' && boxes.length>1 && !best.support
  if(ui && distance(ui,action)>32)log('point_excluded',{kind:system.via,reason:'distance',distance:distance(ui,action)})
  for(const [i,c] of options.entries()){
    const distancePx=distance(action,c.point)
    log('point_candidate',{kind:c.via,rank:i+1,base:c.base,...c.evidence,support:c.support,
      score:c.score,penalty:Math.min(4,distancePx*.16),distance:distancePx,
      pointX:c.point.x,pointY:c.point.y,reason:c!==best?'lower_score':tie?'close_scores':ambiguousBox?'multiple_boxes':'selected'})
  }
  log('point_choice',{count:options.length,reason:!best?'none':tie||ambiguousBox?'tie':best.via,
    related:!!best?.support,score:best?.score,runner:rival?.score})
  if(tie||ambiguousBox)return {action,via:'coordinates',ambiguous:true}
  if(!best)return ui?{action,via:'coordinates'}:system
  if(best.point===ui)return system
  return {via:best.via,action:{...action,x:best.point.x,y:best.point.y}}
}

export async function routeClick(action,frame,uia,log=()=>{},detect=detectIcon,find=outlines,retry=false){
  // Lost accessibility data is an abstention. Never invent missing coordinates.
  const located=Number.isFinite(action.x)&&Number.isFinite(action.y)
  const pending=(async()=>{
    const start=performance.now()
    let result
    try{
      const candidate=await uia(action,frame)
      const a=candidate?.action
      if(a?.name==='click' && [a.x,a.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1000))
        result={action:{...action,x:a.x,y:a.y},via:candidate.via}
      return result
    }
    catch{log('vision_error',{reason:'uia'});return null}
    finally{log('uia_result',{kind:result?.via??'unavailable',pointX:result?.action?.x,pointY:result?.action?.y,ms:Math.round(performance.now()-start)})}
  })()
  const kind=iconKind(action)
  let icon
  if(kind){
    const start=performance.now()
    const stats={count:0}
    try{
      icon=detect(frame,action,kind,stats,!!retry)
      // A rephrased request may reuse evidence only for the very same
      // observed glyph. Re-run the normal range on any disagreement.
      if(retry && typeof retry==='object' && !(icon.refined && sameMark(retry,icon.hit))){
        retry=false
        stats.count=0
        delete stats.label
        delete stats.score
        icon=detect(frame,action,kind,stats,false)
      }
    }catch{icon={status:'unavailable'}}
    log('icon_inference',stats)
    const top=icon.hit??icon.hits?.reduce((a,b)=>!a||a.score<b.score?b:a,null)
    log('icon_probe',{kind,reason:icon.status,label:top?.label??icon.prediction,score:top?.score??icon.score,
      distance:icon.distance,shapeScore:icon.shapeScore,refined:!!icon.refined,retry:!!retry,
      count:icon.hits?.length??Number(!!icon.hit),ms:Math.round(performance.now()-start)})
  }else log('icon_skip',{reason:!located?'no_point':isTrack(action)?'track':
    !action.target&&!action.icon?'no_label':action.icon?'ineligible':!eligible(action,'coordinates')?'filtered':'unknown_shape'})
  const contours=eligible(action,'coordinates')?(async()=>{
    try{return await find(frame,action,log)??[]}catch{log('vision_error',{reason:'outline'});return []}
  })():null
  const result=await pending ?? (located ? {action,via:'unavailable'} : {via:'unavailable'})
  if(!located)return result
  if(isTrack(action) && ['empty','unavailable'].includes(result.via))return {action,via:'track-visual'}
  if(!eligible(action,'coordinates')||
     !['coordinates','model','empty','unavailable','partial','nearby','label'].includes(result.via)){
    log('cv_skip',{kind:result?.via,reason:!eligible(action,'coordinates')?'filtered':'routed'})
    return result
  }
  const boxes=await contours
  return choosePoint(action,frame,result,kind,icon,boxes,log)
}
