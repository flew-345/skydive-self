import {validStroke} from './stroke.mjs'
// Keep keyboard input deliberately small and predictable. Add to this list
// only when the Windows input driver and the model prompt agree.
export const ALLOWED_KEYS = Object.freeze([
  // Escape belongs to the human's system-wide emergency shortcut.
  'ENTER', 'BACKSPACE', 'TAB', 'SPACE', 'DELETE',
  'UP', 'DOWN', 'LEFT', 'RIGHT', 'HOME', 'END', 'PAGEUP', 'PAGEDOWN',
  'SHIFT+TAB', 'SHIFT+ENTER',
  'SHIFT+LEFT', 'SHIFT+RIGHT', 'SHIFT+UP', 'SHIFT+DOWN', 'SHIFT+HOME', 'SHIFT+END',
  'CTRL+L', 'CTRL+A', 'CTRL+C', 'CTRL+V', 'CTRL+X', 'CTRL+Z', 'CTRL+Y', 'CTRL+S', 'CTRL+F',
  'CTRL+LEFT', 'CTRL+RIGHT', 'CTRL+HOME', 'CTRL+END',
])
const iconHints=new Set(['play','pause','back','forward','cross'])
export const supportsIcon=value=>iconHints.has(value)
const KEY_ALLOWLIST = new Set(ALLOWED_KEYS)

export function canonicalKey(value) {
  if (typeof value !== 'string') return ''
  return value.trim().toUpperCase().replace(/\s*\+\s*/g, '+')
}

export function validateAction(action, { width, height, observationId, currentObservationId }) {
  if (!action || typeof action !== 'object' || typeof action.name !== 'string') return { ok: false, reason: 'Invalid action' }
  const fields = { draw_path:['name','points','smooth'], move: ['name', 'x', 'y'], click: ['name', 'x', 'y', 'button', 'count', 'target', 'percent','icon'], drag: ['name', 'x', 'y', 'toX', 'toY'], scroll: ['name', 'x', 'y', 'dx', 'dy'], type: ['name', 'text'], key: ['name', 'key'], wait: ['name', 'ms'], done: ['name', 'text'], ask: ['name', 'text'] }[action.name]
  if (!Array.isArray(fields) || Object.keys(action).some((key) => !fields.includes(key))) return { ok: false, reason: 'Action contains unsupported fields' }
  if (observationId && observationId !== currentObservationId) return { ok: false, reason: 'Stale observation' }
  const point = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1000 && y >= 0 && y <= 1000 && width > 0 && height > 0
  switch (action.name) {
    case 'move':
    case 'click':
      if (!point(action.x, action.y)) return { ok: false, reason: 'Coordinates must be normalized within 0..1000' }
      if (action.name === 'click' && (!['left', 'right', undefined].includes(action.button) || ![undefined, 1, 2].includes(action.count))) return { ok: false, reason: 'Unsupported click options' }
      if (action.name === 'click' && action.percent !== undefined && (!Number.isFinite(action.percent) || action.percent<0 || action.percent>100 || action.button==='right' || action.count===2)) return {ok:false,reason:'Invalid slider percentage'}
      if(action.icon!==undefined && !supportsIcon(action.icon))return {ok:false,reason:'Invalid icon'}
      if (action.name === 'click' && action.target !== undefined && (typeof action.target !== 'string' || action.target.length > 120)) return { ok: false, reason: 'Invalid click target label' }
      break
    case 'draw_path':
      if(!(width>0 && height>0) || !validStroke(action.points) || (action.smooth!==undefined && typeof action.smooth!=='boolean'))
        return {ok:false,reason:'Invalid stroke'}
      break
    case 'drag':
      if (!point(action.x, action.y) || !point(action.toX, action.toY)) return { ok: false, reason: 'Invalid drag coordinates' }
      break
    case 'scroll':
      if ((action.x !== undefined || action.y !== undefined) && !point(action.x, action.y)) return { ok: false, reason: 'Invalid scroll coordinates' }
      if (action.dx === 0 && action.dy === 0) return { ok:false, reason:'Scroll requires movement' }
      if (![action.dx, action.dy].every(Number.isFinite) || Math.abs(action.dx) > 1000 || Math.abs(action.dy) > 1000) return { ok: false, reason: 'Scroll is out of range' }
      break
    case 'type':
      if (typeof action.text !== 'string' || !action.text.length || action.text.length > 4000) return { ok: false, reason: 'Text is invalid or too long' }
      break
    case 'key':
      if (!KEY_ALLOWLIST.has(canonicalKey(action.key))) return { ok: false, reason: 'Key is not allowed' }
      return { ok: true, action: { ...action, key: canonicalKey(action.key) } }
    case 'wait':
      if (!Number.isInteger(action.ms) || action.ms < 0 || action.ms > 5000) return { ok: false, reason: 'Wait is out of range' }
      break
    case 'done':
    case 'ask':
      if (typeof action.text !== 'string' || action.text.length > 4000) return { ok: false, reason: 'Completion text is required' }
      break
    default: return { ok: false, reason: 'Action name is not allowed' }
  }
  return { ok: true, action }
}
