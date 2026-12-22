import fs from 'node:fs'

// Privacy-safe local event log. Callers pass codes and counters, never speech,
// typed text, screenshots or control labels. Logging failures never affect a task.
export class TaskTelemetry {
  constructor(file, { maxBytes = 1_500_000 } = {}) {
    this.file = file
    this.maxBytes = maxBytes
    this.recent = []
  }

  record(event) {
    if (!this.file) return
    try {
      const at = new Date().toISOString()
      const stored = { at, ...event }
      if (['end', 'correction', 'plan_invalid', 'api_error', 'input_failed', 'capture_failed', 'guard', 'complete'].includes(stored.type)) {
        stored.context = this.recent.slice(-8)
      }
      this.recent.push({ at, ...event })
      if (this.recent.length > 12) this.recent.shift()
      const line = JSON.stringify(stored) + '\n'
      try {
        if (fs.statSync(this.file).size + Buffer.byteLength(line) > this.maxBytes)
          fs.renameSync(this.file, this.file + '.1')
      } catch {}
      fs.appendFileSync(this.file, line, 'utf8')
    } catch {}
  }
}
