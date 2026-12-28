import {Worker} from 'node:worker_threads'
import {fileURLToPath} from 'node:url'
import {encodeFrame} from '../vision/frame.mjs'

// Called only for an explicit, point-bearing history inspection. Isolate the
// CPU work and give all paths (including failure/timeout) the same cleanup.
function spawn(){
  const name=fileURLToPath(new URL('../native/visual-evidence.cjs',import.meta.url))
  return new Worker(name.replace(/([\\/])app\.asar([\\/])/,'$1app.asar.unpacked$2'))
}
export function analyze(payload,signal,{start=spawn,budget=550}={}){
  return new Promise(resolve=>{
    if(signal.aborted)return resolve()
    let worker,timer,finished=false
    const cancel=()=>finish()
    function finish(value){
      if(finished)return
      finished=true
      clearTimeout(timer)
      signal.removeEventListener('abort',cancel)
      try{worker?.terminate()?.catch?.(()=>{})}catch{}
      resolve(value)
    }
    try{
      worker=start()
      timer=setTimeout(cancel,budget)
      signal.addEventListener('abort',cancel,{once:true})
      worker.once('error',cancel)
      worker.once('exit',cancel)
      worker.once('message',finish)
      const transfers=['archive','previous','history','current'].map(k=>payload[k]?.buffer).filter(Boolean)
      worker.postMessage(payload,transfers)
    }catch{cancel()}
  })
}
function gray(img,width,height){
  const size=img.getSize()
  const view=size.width===width&&size.height===height?img:img.resize({width,height,quality:'good'})
  const b=view.toBitmap()
  if(b.length!==width*height*4)throw Error('preview size')
  const g=new Uint8Array(b.length/4)
  for(let j=0;j<b.length;j+=4)g[j>>2]=(29*b[j]+150*b[j+1]+77*b[j+2])>>>8
  return g
}
function area([x,y],w,h){
  return ['左上','上部','右上','左侧','中央','右侧','左下','下部','右下'][Math.floor(y*3/h)*3+Math.floor(x*3/w)]
}
function strip(nativeImage,old,latest,w,h,evidence){
  const {p,options}=evidence
  const panels=[{img:old,p},{img:latest,p},...options.map(x=>({img:latest,p:x.p}))]
  // Fit the observed group as well as the small symbol. A fixed square
  // around a repeated icon often cuts off the only distinguishing text.
  const [l,r,u,d]=evidence.bounds
  const extent=(size,a,b,min,max)=>Math.round(Math.min(size*max,Math.max(size*min,a+b+52)))
  const spanX=extent(w,l,r,.34,.91),spanY=extent(h,u,d,.17,.48)
  const centre=(a,b,span)=>Math.max(Math.min(.12*span,28),Math.min(span-Math.min(.12*span,28),(span+a-b)/2))
  const offX=centre(l,r,spanX),offY=centre(u,d,spanY)
  const scale=Math.min(1.8,530/spanX,235/spanY)
  const width=Math.max(1,Math.round(spanX*scale)),height=Math.max(1,Math.round(spanY*scale))
  const pad=8,row=panels.length*(width+pad)-pad
  const canvas=Buffer.alloc(row*height*4,255)
  for(let k=0;k<canvas.length;k+=4)canvas[k]=canvas[k+1]=canvas[k+2]=106
  for(const [i,{img,p:[x,y]}]of panels.entries()){
    const size=img.getSize()
    const cw=Math.max(1,Math.round(size.width*spanX/w)),ch=Math.max(1,Math.round(size.height*spanY/h))
    const clamp=(v,max)=>Math.min(max,Math.max(0,Math.round(v)))
    const rect={width:cw,height:Math.min(ch,size.height),
      x:clamp(x/(w-1)*(size.width-1)-offX*size.width/w,size.width-cw),
      y:clamp(y/(h-1)*(size.height-1)-offY*size.height/h,Math.max(0,size.height-ch))}
    const buf=img.crop(rect).resize({width,height,quality:'best'}).toBitmap()
    if(buf.length!==width*height*4)throw Error('crop size')
    for(let j=0;j<height;j++)buf.copy(canvas,(j*row+i*(width+pad))*4,j*width*4,(j+1)*width*4)
  }
  return encodeFrame(nativeImage.createFromBitmap(canvas,{width:row,height}))
}

export async function historyEvidence(nativeImage,pair,live,point,signal,log,run=analyze){
  const old=nativeImage.createFromBuffer(pair.anchor.packet)
  const {width:pw,height:ph}=old.getSize()
  if(!pw||!ph||pw*ph>720*480||signal.aborted)return
  const screen=live.raw
  const {width,height}=screen.getSize()
  const scale=Math.min(1,1008/width,672/height)
  const w=Math.round(width*scale),h=Math.round(height*scale)
  if(Math.min(w,h,pw,ph)<32||Math.abs((pw/ph)/(w/h)-1)>.025)return
  const t=performance.now()
  const prior=pair.before&&nativeImage.createFromBuffer(pair.before.packet)
  const r=await run({w,h,pw,ph,x:point.x,y:point.y,
    previous:prior?gray(prior,pw,ph):undefined,archive:gray(old,pw,ph),
    history:gray(old,w,h),current:gray(screen,w,h)},signal)
  if(signal.aborted)return
  const ids={frameId:pair.anchor.frameId,previousId:pair.before?.frameId,latestId:live.frameId}
  if(!r){log('visual_evidence',{...ids,status:'unavailable'});return}
  const image=strip(nativeImage,old,screen,w,h,r)
  const alternatives=r.options.map(o=>area(o.p,w,h))
  const context=r.motion?'旧图附近曾有一组局部共同移动的特征。':''
  const text='中间是局部对照图，从左到右为旧图所指附近、较新画面同位置'+
    (alternatives.length?'、较新画面相似区域（'+alternatives.join('、')+'）':'')+'。'+context+
    (r.ambiguous?'有多种可能的位置，排列顺序不表示正确性。':'')+
    '外观相似不证明身份。请自行辨认，定位以最后的当前全屏为准。'
  log('visual_evidence',{...ids,status:'prepared',count:r.options.length,matched:r.motion,
    different:r.different,ambiguous:r.ambiguous,share:r.share,margin:r.margin,support:r.support,
    score:r.detail,ms:Math.round(performance.now()-t)})
  return {image,text}
}
