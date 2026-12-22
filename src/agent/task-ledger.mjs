// The visible task checklist. The realtime model proposes and revises it;
// the runtime keeps only the versioned state and never infers steps from speech.
// The overlay shows a moving slice. Step IDs are stable zero-based positions
// within one task, even when two steps have identical labels.
export const MAX_PLAN_STEPS = 60
const canonical = text => text.normalize('NFKC').trim().replace(/^启动(?=.)/u, '打开')

function clean(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function stepText(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  return [value.text, value.title, value.name, value.step, value.description].find(x => typeof x === 'string') || ''
}

export function planShape(plan) {
  if (typeof plan === 'string') return { type: 'string', length: plan.length }
  if (!plan || typeof plan !== 'object') return { type: typeof plan }
  const steps = plan.steps
  return {
    type: 'object',
    keys: Object.keys(plan).slice(0, 12),
    goal: typeof plan.goal,
    steps: Array.isArray(steps) ? steps.length : typeof steps,
    stepTypes: Array.isArray(steps) ? [...new Set(steps.map(x => typeof x))] : [],
    active: typeof (plan.active ?? plan.current),
    done: Array.isArray(plan.done ?? plan.completed) ? 'array' : typeof (plan.done ?? plan.completed),
  }
}

export function normalizePlan(plan) {
  if (typeof plan === 'string') {
    try { plan = JSON.parse(plan) } catch { return null }
  }
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return null
  const goal = clean(plan.goal ?? plan.objective ?? plan.task, 160)
  if (!goal || !Array.isArray(plan.steps)) return null
  const steps = plan.steps.map(s => clean(stepText(s), 80))
  if (!steps.length || steps.length > MAX_PLAN_STEPS || steps.some(s => !s)) return null
  const ids = plan.steps.map(s => Number.isInteger(s?.id) ? s.id : null)
  const done = new Set()
  if (Array.isArray(plan.done ?? plan.completed)) {
    for (const i of plan.done ?? plan.completed) {
      if (Number.isInteger(i) && i >= 0 && i < steps.length) done.add(i)
      else if (typeof i === 'string') {
        const index = steps.indexOf(i.trim())
        if (index >= 0) done.add(index)
      } else if (i && typeof i === 'object') {
        const text = clean(stepText(i), 80)
        const index = steps.indexOf(text)
        if (index >= 0) done.add(index)
      }
    }
  }
  let active = null
  const activeRaw = plan.active ?? plan.current
  if (typeof activeRaw === 'string') {
    const index = steps.indexOf(activeRaw.trim())
    if (index >= 0 && !done.has(index)) active = index
  } else if (activeRaw && typeof activeRaw === 'object') {
    const index = steps.indexOf(clean(stepText(activeRaw), 80))
    if (index >= 0 && !done.has(index)) active = index
  } else if (Number.isInteger(activeRaw) && activeRaw >= 0 && activeRaw < steps.length && !done.has(activeRaw)) {
    active = activeRaw
  } else {
    const next = steps.findIndex((_, i) => !done.has(i))
    active = next >= 0 ? next : null
  }
  return { goal, steps, ids, done, active }
}

export class TaskLedger {
  constructor({ onChange } = {}) {
    this.onChange = onChange
    this.goal = ''
    this.steps = []
    this.active = null
    this.revision = 0
    this.status = 'idle'
    this.detail = ''
    this.updatedAt = 0
  }

  hasPlan() {
    return Boolean(this.goal && this.steps.length)
  }

  isComplete() {
    return this.hasPlan() && this.steps.every(step => step.status === 'done')
  }

  context() {
    if (!this.hasPlan()) return undefined
    const { goal, steps, active, revision } = this.snapshot()
    return { goal, steps, active, revision }
  }

  snapshot() {
    return {
      goal: this.goal,
      steps: this.steps.map(step => ({ id: step.id, text: step.text, status: step.status })),
      active: this.active,
      revision: this.revision,
      status: this.status,
      detail: this.detail,
      updatedAt: this.updatedAt,
      hasPlan: this.hasPlan(),
    }
  }

  emit() {
    this.updatedAt = Date.now()
    this.onChange?.(this.snapshot())
  }

  reset() {
    this.goal = ''
    this.steps = []
    this.active = null
    this.revision = 0
    this.status = 'idle'
    this.detail = ''
    this.updatedAt = Date.now()
    this.onChange?.(this.snapshot())
  }

  updatePlan(plan, { allowReplace = false } = {}) {
    if (typeof plan === 'string') {
      try { plan = JSON.parse(plan) } catch { return { ok: false, reason: 'invalid_json' } }
    }
    const merge = this.hasPlan() && !allowReplace && this.status !== 'done'
    // Compact updates refer to the saved IDs. Never apply them to a new goal.
    if (merge && plan && typeof plan === 'object' && !Array.isArray(plan) && !('steps' in plan) &&
        Array.isArray(plan.done) && (!plan.goal || plan.goal === this.goal)) {
      const valid = i => Number.isInteger(i) && i >= 0 && i < this.steps.length
      if (!plan.done.every(valid) || (plan.active != null && !valid(plan.active)))
        return { ok: false, reason: 'invalid_step_id' }
      plan = { ...plan, goal: this.goal, steps: this.steps }
    }
    if (Array.isArray(plan?.steps) && plan.steps.length > MAX_PLAN_STEPS)
      return { ok: false, reason: 'plan_capacity' }
    const next = normalizePlan(plan)
    if (!next) return { ok: false, reason: 'invalid_steps' }
    const steps = merge ? this.steps.map(step => ({ ...step })) : []
    const used = new Set()
    let active = null
    for (const [i, text] of next.steps.entries()) {
      const id = next.ids[i]
      let step
      if (merge && id !== null) {
        if (!this.steps[id] || used.has(id)) return { ok: false, reason: 'invalid_step_id' }
        step = steps[id]
        step.text = text
      } else if (merge) {
        step = steps.find(s => !used.has(s.id) && canonical(s.text) === canonical(text))
      }
      if (!step) {
        if (steps.length >= MAX_PLAN_STEPS) return { ok: false, reason: 'plan_capacity' }
        step = { id: steps.length, text, status: 'pending' }
        steps.push(step)
      }
      used.add(step.id)
      if (next.done.has(i)) step.status = 'done'
      if (next.active === i && step.status !== 'done') active = step.id
    }
    if (!merge) this.goal = next.goal
    const previous = merge && steps.find(step => step.status === 'active')
    active ??= previous?.id ?? steps.find(step => step.status !== 'done')?.id ?? null
    // A one-step addendum does not interrupt the current item.
    if (previous && !used.has(previous.id)) active = previous.id
    for (const step of steps) {
      if (step.status !== 'done') step.status = step.id === active ? 'active' : 'pending'
    }
    this.steps = steps
    this.active = active
    this.revision++
    this.status = 'in_progress'
    this.detail = ''
    this.emit()
    return { ok: true, revision: this.revision, merged: merge }
  }

  setStatus(status, detail = '') {
    if (!this.hasPlan()) return
    if (this.status === status && this.detail === detail) return
    this.status = status
    this.detail = detail
    this.emit()
  }

  pause(detail = '') {
    this.setStatus('paused', detail)
  }
}
