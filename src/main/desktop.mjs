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

export function encodeFrame(image) {
  if (!image || image.isEmpty()) throw Error('No frame')
  for (const quality of [82, 68, 50, 34, 22]) {
    const jpeg = image.toJPEG(quality)
    if (jpeg.length && jpeg.length <= 190 * 1024) return jpeg.toString('base64')
  }
  throw Error('Frame too large')
}

export async function capturePrimary(screen, capturer, driver) {
  const { id, bounds, scaleFactor } = screen.getPrimaryDisplay()
  const foreground = driver.foreground()
  const sources = await capturer.getSources({ types: ['screen'],
    thumbnailSize: frameSize(bounds.width * scaleFactor, bounds.height * scaleFactor) })
  const source = sources.find(src => src.display_id === String(id)) ??
    (sources.length === 1 && screen.getAllDisplays().length === 1 ? sources[0] : null)
  if (driver.foreground() !== foreground) throw Error('Focus changed')
  const frame = { id, bounds, scaleFactor, foreground, image: encodeFrame(source?.thumbnail), sample: visualSample(source.thumbnail), time: Date.now() }
  return Object.defineProperty(frame,'raw',{value:source.thumbnail})
}

export async function perform(action, frame, { driver, screen, panel, overlay, pointer, signal, refine, via, trace, proposal, interrupted, beforeClick }) {
  const verify = () => {
    signal.throwIfAborted()
    if(interrupted?.()) throw Error('Speech interruption')
    const display=screen.getPrimaryDisplay()
    if ((frame.scaleFactor && display.scaleFactor !== frame.scaleFactor) ||
        ['x','y','width','height'].some(key=>display.bounds[key]!==frame.bounds[key]) ||
        display.id !== frame.id || Date.now() - frame.time > 20000 ||
        !frame.foreground || driver.foreground() !== frame.foreground ||
        BigInt(frame.foreground) === panel.getNativeWindowHandle().readBigUInt64LE()) throw Error('Stale target')
  }
  verify()
  if (['key', 'type'].includes(action.name) &&
      !driver.sameMonitor(frame.foreground, overlay.getNativeWindowHandle().readBigUInt64LE())) throw Error('Other display')
  const input = driver.forWindow(frame.foreground)
  if (action.name === 'wait') return delay(action.ms, null, { signal })
  if (['click', 'move', 'scroll', 'drag', 'draw_path'].includes(action.name)) {
    const target = (nx, ny) => {
      const p = pointOnDisplay(frame.bounds, nx, ny)
      const b = panel.getBounds()
      if (p.x >= b.x && p.x < b.x+b.width && p.y >= b.y && p.y < b.y+b.height) throw Error('Control panel')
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
    const paint = (pos, click) => pointer({ x: pos.x - frame.bounds.x, y: pos.y - frame.bounds.y, click })
    const glide = async (start, end, steps) => {
      for (let i = 1; i <= steps; i++) {
        await delay(16, null, { signal })
        verify()
        const t = .5 - .5 * Math.cos(Math.PI * i / steps)
        const pos = { x: Math.round(start.x + t*(end.x-start.x)), y: Math.round(start.y + t*(end.y-start.y)) }
        input.move(pos)
        paint(pos, false)
      }
    }
    const start = screen.getCursorScreenPoint()
    await glide(start, p, 14)
    verify()
    if (action.name === 'click') {
      if (refine) {
        const planned = p
        const record = (status,actual) => trace?.({status,via,model:[proposal?.x,proposal?.y],planned,final:p,actual,scale:frame.scaleFactor})
        if (!['coordinates','partial','empty','unavailable'].includes(via)) await delay(130,null,{signal})
        verify()
        if(beforeClick)await beforeClick()
        verify()
        const next = await refine(p)
        verify()
        const b = panel.getBounds()
        if (!next || !Number.isFinite(next.x+next.y) || (next.x>=b.x && next.x<b.x+b.width && next.y>=b.y && next.y<b.y+b.height)) {
          record('uncertain')
          throw Error('Uncertain target')
        }
        if (next.x!==p.x || next.y!==p.y) { p=next; input.move(p) }
        if(beforeClick)await beforeClick()
        verify()
        const actual=screen.getCursorScreenPoint()
        if (Math.hypot(actual.x-p.x,actual.y-p.y)>2) {
          record('drift',actual)
          throw Error('Uncertain target')
        }
        record('verified',actual)
        verify()
      }
      paint(p, true)
      input.click(action.button, action.count)
    }
    if (action.name === 'scroll') input.scroll(action.dx, action.dy)
    if (dest || stroke) {
      if(stroke){
        checkStroke(stroke,frame.bounds,panel.getBounds())
        const actual=screen.getCursorScreenPoint()
        if(Math.hypot(p.x-actual.x,p.y-actual.y)>2)throw Error('Uncertain target')
        if(driver.contains && !stroke.every(q=>driver.contains(frame.foreground,q)))throw Error('Uncertain target')
        verify()
      }
      paint(p, true)
      const release = input.holdLeft()
      let released=false
      const releaseOnce=()=>{if(!released){release();released=true}}
      const abortDrag = () => {
        try { releaseOnce() } catch { /* Never throw inside an abort event. */ }
      }
      signal.addEventListener('abort', abortDrag, { once: true })
      try {
        await delay(85, null, { signal })
        if(stroke){
          const box=panel.getBounds()
          for(const pos of stroke.slice(1)){
            await delay(8,null,{signal})
            verify()
            const actual=screen.getCursorScreenPoint()
            if(Math.hypot(actual.x-p.x,actual.y-p.y)>3 || (driver.contains && !driver.contains(frame.foreground,pos)))
              throw Error('Stroke interrupted')
            const now=panel.getBounds()
            if(now.x!==box.x || now.y!==box.y || box.width!==now.width || box.height!==now.height)throw Error('Control panel moved')
            input.move(pos)
            paint(pos,true)
            p=pos
          }
        } else await glide(p, dest, 25)
      } finally {
        signal.removeEventListener('abort', abortDrag)
        releaseOnce()
      }
    }
  } else if (action.name === 'key') input.key(action.key)
  else if (action.name === 'type') input.type(action.text, signal, verify)
  else throw Error('Unsupported action')
  await delay(420, null, { signal })
}
