import {faultCode} from '../agent/diagnostics.mjs'
import {validStroke,strokeSamples,checkStroke} from '../agent/stroke.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { pointOnDisplay } from '../vision/frame.mjs'

// Retain the original helpers for standalone R2 replays.
export * from '../vision/frame.mjs'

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
    const canReread=['click','move','scroll'].includes(action.name) && !prepareRail
    if(canReread||action.name==='click')Object.assign(info,{startX:start.x,startY:start.y})
    let expected=start,previousMove,issuedMove=false,lastMoveAt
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
        info.recheckDelayMs=Math.round(performance.now()-lastMoveAt)
        info.recheckX=actual.x
        info.recheckY=actual.y
        info.cursorCaughtUp=actual.x===expected.x && actual.y===expected.y
        if(info.cursorCaughtUp)return false
      }else{
        if(Math.hypot(actual.x-expected.x,actual.y-expected.y)<=3)return false
        if(canReread && !info.committed && !info.cursorReread &&
           previousMove && previousMove.x===actual.x && previousMove.y===actual.y){
          Object.assign(info,{cursorReread:true,echoDelayMs:Math.round(performance.now()-lastMoveAt),echoX:actual.x,echoY:actual.y,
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
        if(canReread){lastMoveAt=performance.now();info.moveStep=i}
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
