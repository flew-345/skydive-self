const KEY_ALLOWLIST = new Set(['ENTER', 'BACKSPACE'])

export function validateAction(action, { width, height, observationId, currentObservationId }) {
  if (!action || typeof action !== 'object' || typeof action.name !== 'string') return { ok: false, reason: 'Invalid action' }
  const fields = { move: ['name', 'x', 'y'], click: ['name', 'x', 'y', 'button', 'count'], drag: ['name', 'x', 'y', 'toX', 'toY'], scroll: ['name', 'x', 'y', 'dx', 'dy'], type: ['name', 'text'], key: ['name', 'key'], wait: ['name', 'ms'], done: ['name', 'text'], ask: ['name', 'text'] }[action.name]
  if (!Array.isArray(fields) || Object.keys(action).some((key) => !fields.includes(key))) return { ok: false, reason: 'Action contains unsupported fields' }
  if (observationId && observationId !== currentObservationId) return { ok: false, reason: 'Stale observation' }
  const point = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1000 && y >= 0 && y <= 1000 && width > 0 && height > 0
  switch (action.name) {
    case 'move':
    case 'click':
      if (!point(action.x, action.y)) return { ok: false, reason: 'Coordinates must be normalized within 0..1000' }
      if (action.name === 'click' && (!['left', 'right', undefined].includes(action.button) || ![undefined, 1, 2].includes(action.count))) return { ok: false, reason: 'Unsupported click options' }
      break
    case 'drag':
      if (!point(action.x, action.y) || !point(action.toX, action.toY)) return { ok: false, reason: 'Invalid drag coordinates' }
      break
    case 'scroll':
      if ((action.x !== undefined || action.y !== undefined) && !point(action.x, action.y)) return { ok: false, reason: 'Invalid scroll coordinates' }
      if (![action.dx, action.dy].every(Number.isFinite) || Math.abs(action.dx) > 1000 || Math.abs(action.dy) > 1000) return { ok: false, reason: 'Scroll is out of range' }
      break
    case 'type':
      if (typeof action.text !== 'string' || action.text.length > 4000) return { ok: false, reason: 'Text is invalid or too long' }
      break
    case 'key':
      if (typeof action.key !== 'string' || !KEY_ALLOWLIST.has(action.key.toUpperCase())) return { ok: false, reason: 'Key is not allowed' }
      break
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

