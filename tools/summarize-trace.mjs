// Local only. Aggregate top-level records, never context copies or free text.
import fs from 'node:fs'
import path from 'node:path'

const files = process.argv.slice(2)
if (!files.length) {
  const file = path.join(process.env.APPDATA, 'skydive-self', 'trace.jsonl')
  if (fs.existsSync(file + '.1')) files.push(file + '.1')
  files.push(file)
}
const groups = new Map()
const count = (map, key) => {
  const code = /^[A-Za-z_0-9-]{1,50}$/.test(key ?? '') ? key : 'unknown'
  map.set(code, (map.get(code) ?? 0) + 1)
}
let skipped = 0
for (const file of files) {
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line) continue
    let event
    try { event = JSON.parse(line) } catch { skipped++; continue }
    if (!event?.turnId || !event.taskId || !/^\d+\.\d+\.\d+$/.test(event.version)) {
      skipped++
      continue
    }
    const key = event.version + ' / ' + (/^qwen[\w.-]+$/.test(event.model) ? event.model : 'other')
    if (!groups.has(key)) groups.set(key, {
      tasks: new Set(), turns: new Set(), outcomes: new Map(), corrections: new Map(),
      ages: [], rechecks:new Map(), frames:0, crops:0, freshRetries:0, grounding: new Map(), timings: [], finished: new Set(), rotations: 0,
    })
    const g = groups.get(key)
    g.tasks.add(event.taskId)
    g.turns.add(event.turnId)
    if (event.type === 'first_action' && Number.isFinite(event.ms)) g.timings.push(event.ms)
    if(event.type==='frame_sent'){
      g.frames++
      if(event.kind==='zoom')g.crops++
      if(Number.isFinite(event.ageMs))g.ages.push(event.ageMs)
    }
    if(event.type==='frame_check')count(g.rechecks,event.reason)
    if(event.type==='observation' && event.tool==='retry' && event.fresh)g.freshRetries++
    if (event.type === 'session_rotation') g.rotations++
    if (event.type === 'correction') count(g.corrections, event.code)
    if (event.type === 'action' && event.action === 'click') count(g.grounding, event.grounding)
    if (event.type === 'complete' || (event.type === 'end' && event.phase !== 'ready')) {
      if (!g.finished.has(event.turnId)) count(g.outcomes, event.status ?? event.code)
      g.finished.add(event.turnId)
    }
  }
}
for (const [group, g] of groups) {
  const sorted = g.timings.sort((a,b)=>a-b)
  const percentile = p => sorted[Math.ceil(p*sorted.length)-1] ?? null
  console.log(JSON.stringify({
    group, tasks: g.tasks.size, turns: g.turns.size, rotations: g.rotations,
    vision:{images:g.frames,crops:g.crops,freshRetries:g.freshRetries,checks:Object.fromEntries(g.rechecks),
      ageP95Ms:g.ages.sort((a,b)=>a-b)[Math.ceil(g.ages.length*.95)-1]??null},
    firstActionMs: { samples: sorted.length, p50: percentile(.5), p95: percentile(.95) },
    turnOutcomes: Object.fromEntries(g.outcomes), corrections: Object.fromEntries(g.corrections),
    clickMethods: Object.fromEntries(g.grounding),
  }, null, 2))
}
if (skipped) console.log('Skipped legacy or malformed records:', skipped)
