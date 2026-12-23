import fs from 'node:fs'
import { randomUUID } from 'node:crypto'

// Opt-in verbose diagnosis log (%APPDATA%\skydive-self\diagnostics.jsonl).
// It is intentionally separate from the privacy-safe trace.jsonl: it stores
// command text, raw model output/tool arguments and grounding reasons so a
// long-task failure can be attributed to the model or to the local runtime.
// Never enable it on a screen containing secrets you do not want on disk.
export class TaskDiagnostics {
  constructor(file, {
    version = '',
    runId = randomUUID(),
    maxBytes = 32 * 1024 * 1024,
    now = () => Date.now(),
    mono = () => performance.now(),
  } = {}) {
    this.file = file
    this.version = version
    this.runId = runId
    this.maxBytes = maxBytes
    this.now = now
    this.mono = mono
    this.seq = 0
    this.turnSeq = 0
    if (this.file) {
      this._emit({
        kind: 'meta',
        type: 'run_start',
        at: new Date(this.now()).toISOString(),
        runId: this.runId,
        version: this.version,
        seq: ++this.seq,
        schema: 1,
      })
    }
  }

  _emit(row) {
    if (!this.file) return
    try {
      const line = JSON.stringify(row) + '\n'
      try {
        if (fs.statSync(this.file).size + Buffer.byteLength(line) > this.maxBytes)
          fs.renameSync(this.file, this.file + '.1')
      } catch {}
      fs.appendFileSync(this.file, line, 'utf8')
    } catch {}
  }

  // IDs come from TaskTelemetry so both JSONL files can be joined by taskId/turnId.
  // trace() records the existing compact telemetry events; detail() records the
  // verbose model/executor evidence. Both closures keep the original turn IDs
  // even when a late event arrives after the next command has started.
  beginTurn({ taskId = randomUUID(), turnId = randomUUID(), model = 'unknown', inherited = false } = {}) {
    const commandSeq = ++this.turnSeq
    const base = { runId: this.runId, version: this.version, taskId, turnId, commandSeq, model }
    const start = this.mono()
    const write = kind => (event = {}) => {
      this._emit({
        at: new Date(this.now()).toISOString(),
        ...event,
        ...base,
        kind,
        seq: ++this.seq,
        t: Math.max(0, Math.round(this.mono() - start)),
      })
    }
    const detail = write('detail')
    const trace = write('trace')
    detail({ type: 'turn_start', inherited })
    return { detail, trace, taskId, turnId, commandSeq }
  }
}
