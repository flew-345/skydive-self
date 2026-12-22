// The visible task checklist. The realtime model proposes and revises it;
// the runtime keeps only the versioned state and never infers steps from speech.
const MAX_STEPS = 8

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
  const steps = plan.steps.map(s => clean(stepText(s), 80)).filter(Boolean).slice(0, MAX_STEPS)
  if (!steps.length) return null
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
  return { goal, steps, done, active }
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

  snapshot() {
    return {
      goal: this.goal,
      steps: this.steps.map(step => ({ text: step.text, status: step.status })),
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
    const next = normalizePlan(plan)
    if (!next) return { ok: false, reason: '计划需要 goal 和 1 到 8 个 steps。' }
    const merge = this.hasPlan() && !allowReplace && !this.isComplete()
    if (merge) {
      const old = this.steps.map(step => ({ ...step }))
      const byText = new Map(old.map((step, i) => [step.text, i]))
      for (const [i, text] of next.steps.entries()) {
        if (byText.has(text) && next.done.has(i)) old[byText.get(text)].status = 'done'
      }
      for (const [i, text] of next.steps.entries()) {
        if (!byText.has(text)) old.push({ text, status: next.done.has(i) ? 'done' : 'pending' })
      }
      const previousActive = this.steps.find(step => step.status === 'active')?.text
      const incomingActive = next.active === null ? '' : next.steps[next.active]
      let activeText = previousActive && old.find(step => step.text === previousActive && step.status !== 'done') ? previousActive : ''
      if (!activeText && incomingActive && old.find(step => step.text === incomingActive && step.status !== 'done')) activeText = incomingActive
      const steps = old.slice(0, MAX_STEPS).map(step => ({ ...step, status: step.status === 'done' ? 'done' : 'pending' }))
      const active = activeText ? steps.findIndex(step => step.text === activeText) : steps.findIndex(step => step.status !== 'done')
      if (active >= 0) steps[active].status = 'active'
      this.steps = steps
      this.active = active >= 0 ? active : null
    } else {
      this.goal = next.goal
      this.steps = next.steps.map((text, i) => ({
        text,
        status: next.done.has(i) ? 'done' : i === next.active ? 'active' : 'pending',
      }))
      this.active = next.active
    }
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
