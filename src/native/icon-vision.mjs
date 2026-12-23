import {createRequire} from 'node:module'
import {patch,eligible,sameDisplay,outline} from './control-vision.mjs'
import {isTrack} from './uia.mjs'

let model
const patterns={
  play:/^(播放|继续播放|play|▶️?)$/i, pause:/^(暂停|暂停播放|pause|⏸️?)$/i,
  back:/^(后退|返回|上一页|向左|左箭头|back|previous|‹|<)$/i,
  forward:/^(前进|下一页|向右|右箭头|forward|next|›|>)$/i,
  cross:/^(关闭|关闭窗口|关闭标签页|close|[×✕✖❌x]️?)$/i
}
export function iconKind(a){
  if(a.name!=='click'||!Number.isFinite(a.x)||!Number.isFinite(a.y)||
    (a.count??1)!==1||(a.button??'left')!=='left'||isTrack(a)||!a.target)return
  const label=a.target.trim().replace(/(?:按钮|图标| button| icon)$/i,'')
  const kind=Object.keys(patterns).find(k=>patterns[k].test(label))
  if(a.icon && kind && a.icon!==kind)return
  if(kind==='cross')return kind
  return eligible(a,'coordinates') ? kind || (a.icon==='cross'?undefined:a.icon) : undefined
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
function components(p){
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
    if(bw/bh<.38||bw/bh>1.35||Math.hypot(dx,dy)>16*s)continue
    const v=new Uint8Array(256)
    for(let i=0;i<256;i++){
      const u=l+Math.floor((i%16+.5)*bw/16),y=t+Math.floor((Math.floor(i/16)+.5)*bh/16)
      v[i]=mask[y*w+u]
    }
    const {label,score}=classify(v)
    if(label==='other'||score<.97||!!box.bars!==(label==='pause'))continue
    hits.push({mask:v,label,score,dx,dy,bw,bh,scale:s,x:(p.cx+dx)*1000/(p.w-1),y:(p.cy+dy)*1000/(p.h-1)})
  }
  return hits
}
export function detectIcon(frame,a,kind){
  try{
    const p=patch(frame,a,36)
    if(!p)return {status:'missing'}
    const hits=components(p)
    if(hits.length>1)return {status:'ambiguous'}
    const hit=hits[0]
    if(!hit||Math.hypot(hit.dx,hit.dy)>10*p.scale)return {status:'none'}
    return hit.label===kind?{status:'match',hit}:{status:'conflict'}
  }catch{return {status:'unavailable'}}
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

export async function routeClick(action,frame,uia,log=()=>{},detect=detectIcon){
  // The bridge starts its external UIA query before local inference.
  const pending=uia(action,frame)
  const kind=iconKind(action)
  let icon
  if(kind){
    const start=performance.now()
    icon=detect(frame,action,kind)
    log('icon_probe',{kind,reason:icon.status,ms:Math.round(performance.now()-start)})
  }
  const result=await pending
  if(result?.blocked||!eligible(action,result?.via)||kind==='cross'||action.icon==='cross')return result
  if(icon?.hit){
    const {x,y}=icon.hit
    return {via:'icon',action:{...action,x,y}}
  }
  if(['conflict','ambiguous'].includes(icon?.status))
    return {blocked:true,reason:'局部图标与目标不符或有多个候选，请根据新画面重新定位。'}
  const box=await outline(frame,action)
  log('cv_outline',{reason:!box?'original':box.gap>0?'snap':'inset'})
  return box?{via:'cv',action:{...action,x:box.x,y:box.y}}:result
}
