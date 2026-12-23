import { canonicalKey } from './action-validator.mjs'

const ACTION_FIELDS = Object.freeze({
  draw_path: ['action','points','smooth'],
  drag: ['action', 'x', 'y', 'toX', 'toY'],
  click: ['action', 'x', 'y', 'button', 'count', 'target', 'percent','icon'],
  scroll: ['action', 'x', 'y', 'dx', 'dy'],
  type: ['action', 'text'],
  key: ['action', 'key'],
  move: ['action', 'x', 'y'],
  wait: ['action', 'ms'],
  done: ['action', 'text'],
  ask: ['action', 'text'],
})

export function normalizeModelAction(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.action !== 'string') return { ok: false, reason: 'Invalid model action object' }
  const allowed = ACTION_FIELDS[raw.action]
  if (!Array.isArray(allowed)) return { ok: false, reason: 'Model action is not supported' }
  if (Object.keys(raw).some((key) => !allowed.includes(key))) return { ok: false, reason: 'Model action contained unsupported fields' }
  // Some Omni responses put the complete pair in x. Reject conflicting coordinates.
  if (['move', 'click', 'drag', 'scroll'].includes(raw.action) && Array.isArray(raw.x) && raw.x.length === 2 && raw.y == null) {
    raw = { ...raw, x: raw.x[0], y: raw.x[1] }
  }
  raw={...raw}
  if(raw.action==='drag' && Array.isArray(raw.toX) && raw.toX.length===2 && raw.toY==null)
    [raw.toX,raw.toY]=raw.toX
  // Convert decimal scalars only. Never infer units, fill gaps or clamp.
  for(const field of ['x','y','toX','toY','dx','dy','count','percent','ms']){
    const v=raw[field]
    if(typeof v==='string' && /^-?\d{1,6}(?:\.\d{1,8})?$/.test(v.trim()))raw[field]=Number(v)
  }
  switch (raw.action) {
    case 'draw_path': return {ok:true,action:{name:'draw_path',points:raw.points,smooth:raw.smooth??false}}
    case 'drag': return { ok: true, action: { name: 'drag', x: raw.x, y: raw.y, toX: raw.toX, toY: raw.toY } }
    case 'click': return { ok: true, action: { name: 'click', x: raw.x, y: raw.y, button: raw.button, count: raw.count, target: raw.target, ...(raw.icon===undefined?{}:{icon:raw.icon}), ...(raw.percent === undefined ? {} : {percent:raw.percent}) } }
    case 'scroll': return { ok: true, action: { name: 'scroll', x: raw.x, y: raw.y, dx: raw.dx ?? 0, dy: raw.dy ?? 0 } }
    case 'type': return { ok: true, action: { name: 'type', text: raw.text } }
    case 'key': return { ok: true, action: { name: 'key', key: canonicalKey(raw.key) } }
    case 'move': return { ok: true, action: { name: 'move', x: raw.x, y: raw.y } }
    case 'wait': return { ok: true, action: { name: 'wait', ms: raw.ms ?? 200 } }
    case 'done': return { ok: true, action: { name: 'done', text: raw.text || '任务已完成' } }
    case 'ask': return { ok: true, action: { name: 'ask', text: raw.text || '模型请求确认一项操作' } }
    default: return { ok: false, reason: 'Model action is not supported' }
  }
}
