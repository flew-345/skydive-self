import { visualSample } from '../agent/screen-effect.mjs'

// Screen-space conversion and pixels only. No input dispatch or global desktop handles.
export function pointOnDisplay({ x, y, width, height }, nx, ny) {
  return { x: x + Math.round((width - 1) * nx / 1000), y: y + Math.round((height - 1) * ny / 1000) }
}

export function frameSize(width, height) {
  // Keep the full 1080p budget allowed by the realtime model. Wider captures
  // preserve small icons and text, which directly improves click grounding.
  const scale = Math.min(1, 1920 / width, 1080 / height)
  return { width: Math.round(width * scale), height: Math.round(height * scale) }
}

export function encodeFrame(image,stats) {
  return encodeJpeg(image,stats).toString('base64')
}

export function encodeJpeg(image,stats) {
  if (!image || image.isEmpty()) throw Error('No frame')
  const budget=190*1024
  let view=image,attempts=0,priorArea=Infinity
  for(;;){
    let size=0
    for(const quality of view===image?[82,68,50,34,22]:[34,22]){
      const jpeg=view.toJPEG(quality)
      attempts++
      size=jpeg.length
      if(!size||size>budget)continue
      if(stats)Object.assign(stats,{jpegQuality:quality,jpegBytes:size,encodeAttempts:attempts,reduced:view!==image})
      return jpeg
    }
    // Only an oversized transport copy can be reduced. Always resize from the
    // original, preserving the full viewport and the local coordinate system.
    if(!size||!view.getSize||!image.resize)break
    const {width,height}=view.getSize()
    const area=width*height
    if(!(area>256*144 && area<priorArea))break
    priorArea=area
    const scale=Math.max(Math.sqrt(256*144/area),Math.min(.8,.90*Math.sqrt(budget/size)))
    view=image.resize({width:Math.max(1,Math.floor(width*scale)),
      height:Math.max(1,Math.floor(height*scale)),quality:'good'})
    if(!view||view.isEmpty()||view===image)break
  }
  throw Error('Frame too large')
}

// Keep local pixels independent of the transport's resolution and JPEG budget.
export function focusedView(frame,point){
  if(!frame?.raw || ![point?.x,point?.y].every(n=>Number.isFinite(n)&&n>=0&&n<=1000))return
  const {width:w,height:h}=frame.raw.getSize()
  const width=Math.min(w,Math.max(1,Math.min(640,Math.round(w/3))))
  const height=Math.min(h,Math.max(1,Math.min(400,Math.round(h/3))))
  const x=Math.max(0,Math.min(w-width,Math.round((w-1)*point.x/1000-width/2)))
  const y=Math.max(0,Math.min(h-height,Math.round((h-1)*point.y/1000-height/2)))
  const crop=frame.raw.crop({x,y,width,height})
  const image=encodeFrame(crop.resize({width:width*2,height:height*2,quality:'best'}))
  const at=(n,length)=>Math.round(n*1000/Math.max(1,length-1))
  return {image,rect:[at(x,w),at(y,h),at(x+width-1,w),at(y+height-1,h)]}
}

export async function capturePrimary(screen, capturer, driver, local=false) {
  const { id, bounds, scaleFactor } = screen.getPrimaryDisplay()
  const foreground = driver.foreground()
  const full={width:Math.round(bounds.width*scaleFactor),height:Math.round(bounds.height*scaleFactor)}
  const cloud=frameSize(full.width,full.height)
  const factor=Math.min(1,3840/full.width,2160/full.height)
  const start=performance.now()
  const sources = await capturer.getSources({ types: ['screen'],
    thumbnailSize: local ? {width:Math.round(full.width*factor),height:Math.round(full.height*factor)} : cloud })
  const sourceMs=performance.now()-start
  // The display service does not expose the time the pixels were produced.
  // Keep the estimate inside the acquisition interval, excluding local work.
  const visualTime=Date.now()-Math.round(sourceMs/2)
  const source = sources.find(src => src.display_id === String(id)) ??
    (sources.length === 1 && screen.getAllDisplays().length === 1 ? sources[0] : null)
  if (driver.foreground() !== foreground) throw Error('Focus changed')
  const raw=source?.thumbnail
  if(!raw||raw.isEmpty())throw Error('No frame')
  return desktopFrame({id,bounds,scaleFactor,foreground,visualTime,sourceMs:Math.round(sourceMs)},
    raw.getSize?.()??full,raw,()=>raw,local)
}

// Only an actual consumer of full-resolution coordinates or media causes a
// native bitmap to be materialized. Sampling uses the detached preview.
export function desktopFrame(meta,size,source,readRaw,local){
  const sampling=performance.now()
  const sample=visualSample(source)
  const frame={...meta,sample,time:Date.now(),sampleMs:Math.round(performance.now()-sampling)}
  const cloud=frameSize(size.width,size.height)
  let encoded
  Object.defineProperty(frame,'pixelSize',{value:size})
  Object.defineProperty(frame,'raw',{get:readRaw})
  Object.defineProperty(frame,'image',{enumerable:true,get(){
    if(!encoded){
      const start=performance.now()
      const raw=readRaw()
      const resize=local && (raw.getSize().width>cloud.width || raw.getSize().height>cloud.height)
      const image=resize?raw.resize({...cloud,quality:'best'}):raw
      const ready=performance.now()
      encoded=encodeFrame(image,frame)
      frame.resizeMs=Math.round(ready-start)
      frame.encodeMs=Math.round(performance.now()-ready)
    }
    return encoded
  }})
  if(!local)void frame.image
  return frame
}

// Only the input driver can act on this immutable snapshot.
