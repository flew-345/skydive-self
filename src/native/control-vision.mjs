import {getCV} from './track-vision.mjs'
import {isTrack,sensitive} from './uia.mjs'

export function eligible(a,via) {
  return Number.isFinite(a?.x) && Number.isFinite(a.y) && ['coordinates','empty'].includes(via) && a?.name==='click' &&
    (a.button??'left')==='left' && (a.count??1)===1 && !!a.target?.trim() &&
    !isTrack(a) && !sensitive.test(a.target) &&
    !/输入|编辑|文本|搜索框|地址栏|标签页|滚动|画布|拖动|text|edit|field|input|tab|scroll|canvas|drag/i.test(a.target)
}

export function patch(frame,a,radius,vertical=radius) {
  const image=frame?.raw
  if(!image)return
  const {width:w,height:h}=image.getSize()
  const scale=w/frame.bounds.width
  const cx=Math.round((w-1)*a.x/1000), cy=Math.round((h-1)*a.y/1000)
  const r=Math.ceil(radius*scale)
  const ry=Math.ceil(vertical*scale)
  const x=Math.max(0,cx-r), y=Math.max(0,cy-ry)
  const width=Math.min(w,cx+r+1)-x,height=Math.min(h,cy+ry+1)-y
  if(scale<0.65 || width<12 || height<12)return
  const data=image.crop({x,y,width,height}).toBitmap()
  if(data.length===width*height*4)return {data,width,height,x,y,cx,cy,w,h,scale}
}

function gray(cv,p,alloc) {
  const src=cv.matFromArray(p.height,p.width,cv.CV_8UC4,p.data)
  const dst=alloc()
  try {cv.cvtColor(src,dst,cv.COLOR_BGRA2GRAY)} finally {src.delete()}
  return dst
}

async function analyze(run) {
  const mats=[]
  try {
    const cv=await getCV()
    const alloc=(m=new cv.Mat())=>{mats.push(m);return m}
    return run(cv,alloc)
  } catch {return null}
  finally {for(const m of mats)m.delete()}
}

export async function outline(frame,a) {
  return analyze((cv,alloc)=>{
    const p=patch(frame,a,160,72)
    if(!p)return null
    const {width,height,cx,cy,scale:s}=p
    const edges=alloc(), contours=alloc(new cv.MatVector())
    const mono=gray(cv,p,alloc)
    cv.Canny(mono,edges,45,110)
    cv.findContours(edges,contours,alloc(),cv.RETR_LIST,cv.CHAIN_APPROX_SIMPLE)
    if(contours.size()>180)return null
    const boxes=[]
    for(let i=0;i<contours.size();i++){
      const c=alloc(contours.get(i))
      const {x,y,width:w,height:h}=cv.boundingRect(c)
      if(x<2||y<2||x+w>=width-1||y+h>=height-1||
        w<14*s||h<14*s||w>144*s||h>54*s||w<h*.75||w>h*5||
        cv.contourArea(c)<.86*(w-1)*(h-1))continue
      const left=p.x+x,top=p.y+y
      const dx=left+(w-1)/2-cx,dy=top+(h-1)/2-cy
      const margin=Math.min((w-1)/2-Math.abs(dx),(h-1)/2-Math.abs(dy))
      // Count neighbours beyond the snapping distance, including near corners.
      const gap=Math.hypot(Math.max(0,Math.abs(dx)-(w-1)/2),Math.max(0,Math.abs(dy)-(h-1)/2))
      if(gap>10*s)continue
      if(boxes.some(b=>Math.max(Math.abs(b.dx-dx),Math.abs(b.dy-dy))<=2*s))continue
      boxes.push({x,y,dx,dy,w,h,margin,gap})
    }
    if(boxes.length!==1)return null
    const b=boxes[0]
    if(b.gap>6*s || b.margin>4*s)return null
    // Small outlined glyphs can be rectangular too. Require a contrasting
    // filled interior for compact shapes, sampling past the border strokes.
    if(b.w<=32*s && b.h<=32*s){
      const pixels=mono.data, pad=Math.ceil(2*s)
      const {x,y,w,h}=b
      const background=[]
      for(const distance of [3,6,9]){
        const offset=Math.ceil(distance*s)
        const l=x-offset,r=x+w-1+offset,t=y-offset,u=y+h-1+offset
        if(l<0||r>=width||t<0||u>=height)continue
        for(let i=x;i<x+w;i++)background.push(pixels[t*width+i],pixels[u*width+i])
        for(let j=y;j<y+h;j++)background.push(pixels[j*width+l],pixels[j*width+r])
      }
      if(!background.length)return null
      background.sort((a,b)=>a-b)
      const bg=background[background.length/2]
      let bright=0,dark=0
      for(let j=y+pad;j<y+h-pad;j++)for(let i=x+pad;i<x+w-pad;i++){
        const diff=pixels[j*width+i]-bg
        if(diff>32)bright++
        if(diff< -32)dark++
      }
      if(Math.max(bright,dark)<.68*(w-2*pad)*(h-2*pad))return null
    }
    // For an outside miss, cross only the nearest edge and land a few pixels inside.
    const depth=b.gap>0?4:6
    const inset=(delta,size)=>Math.sign(delta)*Math.max(0,Math.abs(delta)-(size-1)/2+depth*s)
    const dx=inset(b.dx,b.w),dy=inset(b.dy,b.h)
    const factor=Math.min(1,(b.gap>0?10:6)*s/Math.hypot(dx,dy))
    return {...b,scale:s,x:(cx+dx*factor)*1000/(p.w-1),y:(cy+dy*factor)*1000/(p.h-1)}
  })
}

export function sameDisplay(a,b){
  return a?.foreground===b?.foreground && a.id===b.id && a.scaleFactor===b.scaleFactor &&
    ['width','height','x','y'].every(k=>a.bounds[k]===b.bounds[k])
}

export async function stable(before,after,proposal) {
  if(!sameDisplay(before,after))return false
  const a=await outline(before,proposal),b=await outline(after,proposal)
  return !!a && !!b && a.scale===b.scale &&
    ['dx','dy','w','h'].every(k=>Math.abs(a[k]-b[k])<=2*a.scale)
}

export async function localEffect(before,after,a) {
  if(!sameDisplay(before,after))return null
  return analyze((cv,alloc)=>{
    const p=patch(before,a,26),q=patch(after,a,26)
    if(!p||!q||p.width!==q.width||p.height!==q.height||p.w!==q.w||p.h!==q.h)return null
    const diff=alloc()
    cv.absdiff(gray(cv,p,alloc),gray(cv,q,alloc),diff)
    cv.threshold(diff,diff,30,255,cv.THRESH_BINARY)
    return cv.countNonZero(diff)>.06*p.width*p.height?'changed':'unchanged'
  })
}
