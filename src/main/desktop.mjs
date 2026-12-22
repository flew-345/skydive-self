import { visualSample } from '../agent/screen-effect.mjs'
import { setTimeout as delay } from 'node:timers/promises'
import { canonicalKey } from '../agent/action-validator.mjs'

export class FocusCheckError extends Error {
  constructor(check) {
    super(check?.reason || '输入焦点未确认，已暂停输入。')
    this.name = 'FocusCheckError'
    this.code = 'FOCUS_CHECK'
    this.kind = check?.kind || 'unverified'
  }
}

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
  return { id, bounds, scaleFactor, foreground, image: encodeFrame(source?.thumbnail), sample: visualSample(source.thumbnail), time: Date.now() }
}

export async function perform(action, frame, { driver, screen, panel, overlay, pointer, signal, verifyFocus, focusAnchor, recheck }) {
  let started=false
  const verify = () => {
    signal.throwIfAborted()
    if (screen.getPrimaryDisplay().id !== frame.id || (!recheck && Date.now() - frame.time > 20000) ||
        !frame.foreground || driver.foreground() !== frame.foreground ||
        BigInt(frame.foreground) === panel.getNativeWindowHandle().readBigUInt64LE())
      throw Object.assign(Error('Stale target'),{code:started?'PARTIAL_INPUT':'STALE_FRAME',reason:'window'})
  }
  verify()
  if (['key', 'type'].includes(action.name) &&
      !driver.sameMonitor(frame.foreground, overlay.getNativeWindowHandle().readBigUInt64LE())) throw Error('Other display')
  const input = driver.forWindow(frame.foreground)
  const entersText = action.name === 'type' || (action.name === 'key' && canonicalKey(action.key) === 'CTRL+V')
  let focus = null
  if (entersText && typeof verifyFocus === 'function') {
    const check = await verifyFocus(action, frame, focusAnchor, signal)
    signal.throwIfAborted()
    if (!check?.ok) throw new FocusCheckError(check)
    focus = check
    verify()
  }
  if (action.name === 'wait') return delay(action.ms, null, { signal })
  if (['click', 'move', 'scroll', 'drag'].includes(action.name)) {
    const target = (nx, ny) => {
      const p = pointOnDisplay(frame.bounds, nx, ny)
      const b = panel.getBounds()
      if (p.x >= b.x && p.x < b.x+b.width && p.y >= b.y && p.y < b.y+b.height) throw Error('Control panel')
      return p
    }
    const p = target(action.x ?? 500, action.y ?? 500)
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
    if(recheck && action.name!=='move')await recheck()
    verify()
    if (action.name === 'click') {
      paint(p, true)
      input.click(action.button, action.count)
    }
    if (action.name === 'scroll') input.scroll(action.dx, action.dy)
    if (dest) {
      paint(p, true)
      started=true
      const release = input.holdLeft()
      const abortDrag = () => {
        try { release() } catch { /* Never throw inside an abort event. */ }
      }
      signal.addEventListener('abort', abortDrag, { once: true })
      try {
        await delay(85, null, { signal })
        await glide(p, dest, 25)
      } finally {
        signal.removeEventListener('abort', abortDrag)
        if (!signal.aborted) release()
      }
    }
  } else {
    if(recheck)await recheck()
    verify()
    if (action.name === 'key') input.key(action.key)
    else if (action.name === 'type') { started=true; input.type(action.text, signal, verify) }
    else throw Error('Unsupported action')
  }
  return focus ? { focus } : undefined
}
