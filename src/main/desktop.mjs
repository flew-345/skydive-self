import {faultCode} from '../agent/diagnostics.mjs'
import {validStroke,strokeSamples,checkStroke} from '../agent/stroke.mjs'
import { visualSample } from '../agent/screen-effect.mjs'
import { setTimeout as delay } from 'node:timers/promises'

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
function commit(value,info){
  info.committed=true
  info.commitAt=performance.now()
  return Object.freeze({...value})
}

// Record checks in memory. Only emit after the operation or on failure, never between
// the final mouse movement and the press. Do not read window titles or typed data.
export async function perform(action,frame,options){
  const info={inputPhase:'prepare',delivery:'not_sent',scale:frame.scaleFactor}
  const started=performance.now()
  try{
    const result=await execute(action,frame,options,info)
    info.status='ok'
    if(action.name==='wait')info.delivery='not_applicable'
    return result
  }catch(error){
    info.status='failed'
    info.reason=info.reason||faultCode(error)
    if(info.delivery==='attempted' && info.packetsSent)info.delivery='partial'
    if(info.delivery==='attempted' && ['driver_focus','unsupported_key'].includes(info.reason))info.delivery='not_sent'
    try{error.inputDiagnostic=info}catch{}
    throw error
  }finally{
    try{
      info.duration=Math.round(performance.now()-started)
      if(info.committed){
        info.prepareMs=Math.round(info.commitAt-started)
        info.sendMs=Math.round((info.sentAt??performance.now())-info.commitAt)
        delete info.commitAt
        delete info.sentAt
      }
      options.diagnostic?.(info)
    }catch{}
  }
}

async function execute(action, frame, { driver, screen, panel, overlay, pointer, signal, via, trace, proposal, interrupted, prepareRail, onCommit },info) {
  let sentPoint,cursor
  const verify = () => {
    signal.throwIfAborted()
    if(interrupted?.()) throw Error('Speech interruption')
    const display=screen.getPrimaryDisplay()
    const fail=reason=>{info.reason=reason;throw Error('Stale target')}
    info.frameId=frame.frameId
    info.frameAge=Date.now()-frame.time
    info.liveScale=display.scaleFactor
    if(frame.scaleFactor && display.scaleFactor!==frame.scaleFactor)fail('scale_changed')
    if(['x','y','width','height'].some(k=>display.bounds[k]!==frame.bounds[k]))fail('bounds_changed')
    if(display.id!==frame.id)fail('display_changed')
    if(info.frameAge>20000)fail('frame_expired')
    if(!frame.foreground)fail('no_foreground')
    info.sameWindow=driver.foreground()===frame.foreground
    if(!info.sameWindow)fail('focus_changed')
    if(BigInt(frame.foreground)===panel.getNativeWindowHandle().readBigUInt64LE())fail('panel_focus')
  }
  verify()
  if (['key', 'type'].includes(action.name) &&
      !driver.sameMonitor(frame.foreground, overlay.getNativeWindowHandle().readBigUInt64LE())) throw Error('Other display')
  const input = driver.forWindow(frame.foreground,info)
  if (action.name === 'wait') return delay(action.ms, null, { signal })
  if (['click', 'move', 'scroll', 'drag', 'draw_path'].includes(action.name)) {
    const panelCheck=(p,b)=>{
      Object.assign(info,{panelX:b.x,panelY:b.y,panelW:b.width,panelH:b.height,
        checkedX:p?.x,checkedY:p?.y,panelHit:p? p.x>=b.x && p.x<b.x+b.width && p.y>=b.y && p.y<b.y+b.height:undefined})
      return info.panelHit
    }
    const target = (nx, ny) => {
      const p = pointOnDisplay(frame.bounds, nx, ny)
      const b = panel.getBounds()
      if (panelCheck(p,b)) throw Error('Control panel')
      return p
    }
    let stroke
    if(action.name==='draw_path'){
      if(!validStroke(action.points))throw Error('Invalid stroke')
      stroke=strokeSamples(action.points.map(([x,y])=>target(x,y)),action.smooth)
      checkStroke(stroke,frame.bounds,panel.getBounds())
    }
    let p = stroke?.[0] ?? target(action.x ?? 500, action.y ?? 500)
    const dest = action.name === 'drag' ? target(action.toX, action.toY) : null
    const paint = (pos,click) => {
      try{pointer({x:pos.x-frame.bounds.x,y:pos.y-frame.bounds.y,click})}catch{info.overlayError=true}
    }
    const start=screen.getCursorScreenPoint()
    if(action.name==='click')Object.assign(info,{startX:start.x,startY:start.y})
    let expected=start,previousMove,issuedMove=false
    const drifted=(actual,planned)=>{
      const dx=actual.x-planned.x,dy=actual.y-planned.y
      if(Math.hypot(dx,dy)<=3)return false
      Object.assign(info,{cursorDX:dx,cursorDY:dy,actualX:actual.x,actualY:actual.y,plannedX:planned.x,plannedY:planned.y})
      return true
    }
    // Only an exact echo of the preceding commanded move is ambiguous.
    // Never move the pointer to prove ownership. Read passively at most once.
    const checkpoint=(second=false)=>{
      verify()
      if(!driver.cursor)return false
      const actual=driver.cursor()
      if(second){
        info.recheckX=actual.x
        info.recheckY=actual.y
        info.cursorCaughtUp=actual.x===expected.x && actual.y===expected.y
        if(info.cursorCaughtUp)return false
      }else{
        if(Math.hypot(actual.x-expected.x,actual.y-expected.y)<=3)return false
        if(action.name==='click' && !prepareRail && !info.committed && !info.cursorReread &&
           previousMove && previousMove.x===actual.x && previousMove.y===actual.y){
          Object.assign(info,{cursorReread:true,echoX:actual.x,echoY:actual.y,
            expectedX:expected.x,expectedY:expected.y})
          return true
        }
      }
      // A failed reread is a stop even if only slightly off. No replay.
      Object.assign(info,{cursorDX:actual.x-expected.x,cursorDY:actual.y-expected.y,
        actualX:actual.x,actualY:actual.y,plannedX:expected.x,plannedY:expected.y,reason:'cursor_drift'})
      throw Error('User takeover')
    }
    const travel=async(from,to,steps,includeEnd)=>{
      for(let i=1;i<steps+Number(includeEnd);i++){
        await delay(8,null,{signal})
        if(checkpoint()){
          await delay(8,null,{signal})
          checkpoint(true)
        }
        const t=.5-.5*Math.cos(Math.PI*i/steps)
        if(issuedMove)previousMove=expected
        expected={x:Math.round(from.x+t*(to.x-from.x)),y:Math.round(from.y+t*(to.y-from.y))}
        input.move(expected)
        issuedMove=true
        paint(expected,false)
      }
    }
    info.inputPhase='glide'
    const distance=Math.hypot(start.x-p.x,start.y-p.y)
    const steps=Math.min(7,Math.max(1,Math.ceil(distance/140)))
    await travel(start,p,steps,false)
    const planned=p
    if(action.name==='click' && prepareRail){
      // A hidden rail can be exposed by previewing the point. This is the only
      // path that needs a hover, and has no second UIA or model round-trip.
      checkpoint()
      input.move(planned)
      expected=planned
      paint(planned,false)
      const rail=await prepareRail(planned)
      if(rail && Number.isFinite(rail.y) && rail.y>=frame.bounds.y && rail.y<frame.bounds.y+frame.bounds.height)
        p={x:planned.x,y:rail.y}
    }
    info.inputPhase='precommit'
    if(checkpoint()){
      await delay(8,null,{signal})
      checkpoint(true)
    }
    if(panelCheck(p,panel.getBounds()))throw Error('Control panel')
    if(stroke){
      checkStroke(stroke,frame.bounds,panel.getBounds())
      if(driver.contains && !stroke.every(q=>driver.contains(frame.foreground,q)))throw Error('Uncertain target')
    }
    try{onCommit?.()}catch{}
    p=commit(p,info)
    info.inputPhase='final_move'
    input.move(p)
    expected=p
    if(action.name==='click'){
      info.inputPhase='press'
      info.delivery='attempted'
      input.click(action.button,action.count)
      info.delivery='sent'
      info.sentAt=performance.now()
      sentPoint=p
      try{
        cursor=screen.getCursorScreenPoint()
        trace?.({status:'sent',via,model:[proposal?.x,proposal?.y],planned,final:p,actual:cursor,scale:frame.scaleFactor})
      }catch{}
      paint(p,true)
    }else if(action.name==='move'){
      info.delivery='sent'
      paint(p,false)
    }else if(action.name==='scroll'){
      info.inputPhase='scroll'
      info.delivery='attempted'
      input.scroll(action.dx,action.dy)
      info.delivery='sent'
      paint(p,false)
    }
    if (dest || stroke) {
      info.inputPhase='press'
      info.delivery='attempted'
      const release = input.holdLeft()
      info.delivery='partial'
      info.inputPhase='drag'
      let released=false
      const releaseOnce=()=>{if(!released){release();released=true}}
      const abortDrag = () => {
        try { releaseOnce() } catch { /* Never throw inside an abort event. */ }
      }
      signal.addEventListener('abort', abortDrag, { once: true })
      try {
        paint(p,true)
        await delay(24,null,{signal})
        if(stroke){
          const box=panel.getBounds()
          for(const pos of stroke.slice(1)){
            await delay(8,null,{signal})
            verify()
            const actual=screen.getCursorScreenPoint()
            if(drifted(actual,p) || (driver.contains && !driver.contains(frame.foreground,pos)))
              throw Error('Stroke interrupted')
            const now=panel.getBounds()
            if(now.x!==box.x || now.y!==box.y || box.width!==now.width || box.height!==now.height)throw Error('Control panel moved')
            input.move(pos)
            paint(pos,true)
            p=pos
          }
        } else await travel(p,dest,Math.min(32,Math.max(8,Math.ceil(Math.hypot(dest.x-p.x,dest.y-p.y)/40))),true)
      } finally {
        signal.removeEventListener('abort', abortDrag)
        releaseOnce()
      }
      info.delivery='sent'
    }
  } else if(action.name==='key'||action.name==='type'){
    try{onCommit?.()}catch{}
    action=commit(action,info)
    info.inputPhase='keyboard'
    info.delivery='attempted'
    if(action.name==='key')input.key(action.key)
    else input.type(action.text,signal,verify)
    info.delivery='sent'
  } else throw Error('Unsupported action')
  info.sentAt??=performance.now()
  info.inputPhase='complete'
  if(sentPoint)return {sentPoint,cursor}
}
