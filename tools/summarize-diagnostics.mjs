// Read the opt-in verbose diagnostics.jsonl and produce a per-command report.
// Usage: node tools/summarize-diagnostics.mjs [file ...] [--last N] [--turn ID]
//        [--command N] [--full] [--json] [--out report.md]
// Default files: %APPDATA%\skydive-self\diagnostics.jsonl (+ .1 if present).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const COMMON = new Set(['at', 'kind', 'type', 'runId', 'version', 'taskId', 'turnId', 'commandSeq', 'model', 'seq', 't'])

const fmtSeconds = ms => Number.isFinite(ms) ? (ms / 1000).toFixed(2) + 's' : '?'
const short = (id, n = 8) => typeof id === 'string' ? id.slice(0, n) : '?'
const oneLine = (s, max = 220) => {
  const text = String(s ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max - 1) + '…' : text
}
const cell = (s, max = 220) => oneLine(s, max).replace(/\|/g, '\\|')

function jsonSafe(value) {
  try { return JSON.parse(JSON.stringify(value)) } catch { return String(value) }
}
function compact(value) {
  if (value === undefined) return ''
  try { return JSON.stringify(jsonSafe(value)) } catch { return String(value) }
}
function argsText(value) {
  if (typeof value !== 'string') return compact(value)
  try { return JSON.stringify(JSON.parse(value)) } catch { return value }
}
function argsPretty(value) {
  if (typeof value !== 'string') return JSON.stringify(jsonSafe(value), null, 2)
  try { return JSON.stringify(JSON.parse(value), null, 2) } catch { return value }
}

function lastDetail(turn, type) {
  for (let i = turn.events.length - 1; i >= 0; i--) {
    const event = turn.events[i]
    if (event.kind === 'detail' && event.type === type) return event
  }
}
function lastAny(turn, type) {
  for (let i = turn.events.length - 1; i >= 0; i--) if (turn.events[i].type === type) return turn.events[i]
}
function detailEvents(turn, type) {
  return turn.events.filter(e => e.kind === 'detail' && e.type === type)
}
function traceCounts(turn, type, field) {
  const map = {}
  for (const event of turn.events) {
    if (event.kind !== 'trace' || event.type !== type) continue
    const key = /^[A-Za-z_0-9-]{1,50}$/.test(String(event[field] ?? '')) ? String(event[field]) : 'unknown'
    map[key] = (map[key] ?? 0) + 1
  }
  return map
}
function countBy(items) {
  const map = {}
  for (const item of items) {
    const key = /^[A-Za-z_0-9-]{1,60}$/.test(String(item ?? '')) ? String(item) : 'unknown'
    map[key] = (map[key] ?? 0) + 1
  }
  return map
}

export function parseDiagnostics(text) {
  const events = []
  let bad = 0
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      const event = JSON.parse(line)
      if (event && typeof event === 'object') events.push(event)
      else bad++
    } catch { bad++ }
  }
  return { events, bad }
}

export function groupTurns(events) {
  const turns = new Map()
  for (const event of events) {
    if (!event?.turnId) continue
    if (!turns.has(event.turnId)) {
      turns.set(event.turnId, {
        turnId: event.turnId, taskId: event.taskId, runId: event.runId,
        commandSeq: event.commandSeq, model: event.model, version: event.version,
        inherited: false, events: [],
      })
    }
    const turn = turns.get(event.turnId)
    turn.events.push(event)
    if (event.kind === 'detail' && event.type === 'turn_start') turn.inherited = Boolean(event.inherited)
  }
  for (const turn of turns.values()) analyzeTurn(turn)
  return [...turns.values()]
}

function analyzeTurn(turn) {
  const responses = detailEvents(turn, 'model_response').sort((a, b) => (a.responseSeq ?? 0) - (b.responseSeq ?? 0))
  const commandEvent = lastDetail(turn, 'command_text')
  const command = commandEvent?.text ?? lastDetail(turn, 'turn_context')?.ledger?.goal ?? ''
  const commandFinal = commandEvent ? commandEvent.final !== false : null
  const commandSource = commandEvent?.source ?? (commandEvent ? 'asr-final' : null)
  const completion = lastDetail(turn, 'completion')
  const end = lastDetail(turn, 'end_detail')
  const traceComplete = lastAny(turn, 'complete')
  const traceEnd = lastAny(turn, 'end')
  const outcome = completion
    ? { status: completion.status, message: completion.message ?? '', at: completion.t ?? null }
    : end
      ? { status: end.code, message: end.message ?? '', at: end.t ?? null }
      : traceComplete
        ? { status: traceComplete.status, message: '', at: traceComplete.t ?? null }
        : traceEnd
          ? { status: traceEnd.code, message: '', at: traceEnd.t ?? null }
          : null
  const elapsedMs = turn.events.reduce((max, event) => Number.isFinite(event.t) ? Math.max(max, event.t) : max, 0)
  const corrections = detailEvents(turn, 'correction_decision').map(e => e.code)
  const routes = detailEvents(turn, 'route_decision').map(e => e.route)
  const ledgers = turn.events.filter(e => e.kind === 'detail' && e.ledger?.steps).map(e => e.ledger)
  const ledger = completion?.ledger ?? ledgers.at(-1) ?? null
  const info = {
    ...turn,
    command, commandFinal, commandSource, outcome, elapsedMs, responses, ledger,
    counts: {
      responses: responses.length,
      toolCalls: responses.reduce((n, r) => n + (Array.isArray(r.calls) ? r.calls.length : 0), 0),
      actionAttempts: detailEvents(turn, 'action_attempt').length,
      actionErrors: detailEvents(turn, 'action_error').length,
      corrections: corrections.length,
    },
    corrections: countBy(corrections), routes: countBy(routes),
    traceGuards: traceCounts(turn, 'guard', 'code'),
    traceObservations: traceCounts(turn, 'observation', 'tool'),
  }
  for (const response of responses) response._handling = handling(turn, response.responseSeq)
  turn.summary = info
  return info
}

function handling(turn, responseSeq) {
  const events = turn.events.filter(e => e.kind === 'detail' && e.responseSeq === responseSeq)
  const parts = []
  for (const event of events) {
    if (event.type === 'route_decision') {
      if (event.route === 'observation') parts.push('观察 ' + event.tool)
      else if (event.route === 'launch_sequence') parts.push('启动 ' + (event.targets ?? []).join(', '))
      else if (event.route === 'done_request') parts.push('请求 done')
      else if (event.route === 'ask') parts.push('ask')
      else parts.push(event.route)
    } else if (event.type === 'plan_update') parts.push(event.ok ? '清单更新' : '清单拒绝 ' + (event.reason ?? ''))
    else if (event.type === 'ground_result') {
      if (event.blocked) parts.push('定位拦截 ' + (event.code ?? ''))
      else if (event.via) parts.push('定位 ' + event.via)
    } else if (event.type === 'action_error') parts.push('动作错误 ' + (event.code ?? ''))
    else if (event.type === 'action_evidence') parts.push(`${event.effect ?? '?'}/${event.scope ?? '?'}`)
    else if (event.type === 'correction_decision') parts.push('纠正 ' + event.code)
    else if (event.type === 'completion_decision') parts.push('判定 ' + event.outcome)
    else if (event.type === 'completion_check' && event.issue && !events.some(x => x.type === 'completion_decision')) parts.push('验收未过')
  }
  return [...new Set(parts)].join(' → ')
}

function fmtCall(call, shortArgs = false) {
  const name = call.name || 'unknown_tool'
  return `${name} ${shortArgs ? argsText(call.arguments) : argsText(call.arguments)}`
}

function responseSummary(turn, response, full = false) {
  const calls = Array.isArray(response.calls) ? response.calls : []
  const text = String(response.text ?? '').trim()
  let out
  if (calls.length) out = calls.map(c => fmtCall(c)).join(' ; ')
  else if (text) out = '文本：' + oneLine(text, full ? 500 : 180)
  else out = '空响应'
  return cell(out, full ? 1000 : 220)
}

function usageText(usage) {
  if (!usage) return ''
  return compact(usage)
}

function fmtDetail(event) {
  switch (event.type) {
    case 'turn_context':
      return `回合上下文：autoVad=${event.autoVad} inherited=${event.inherited} maxTokens=${event.maxTokens} tools=${(event.tools ?? []).join(', ')}`
    case 'command_draft': return `指令识别草稿：${oneLine(event.text, 500)}`
    case 'command_text': return `用户指令（${event.final === false ? 'ASR 未定稿，草稿回退' : 'ASR 定稿'}${event.source ? ' / ' + event.source : ''}）：\n> ${String(event.text ?? '').replace(/\n/g, '\n> ')}`
    case 'audio_committed': return `语音提交：phase=${event.phase} steps=${event.steps} manual=${event.manualCommit} autoVad=${event.autoVad} frame=${event.frameId ?? '-'}`
    case 'model_generation_started': return `模型开始生成：responseId=${event.responseId ?? '-'} steps=${event.steps} phase=${event.phase}`
    case 'model_response': {
      const lines = [`模型响应 #${event.responseSeq}（status=${event.status ?? '-'}，steps=${event.steps ?? '-'}，frame=${event.frameId ?? '-'}）`]
      if (event.text) lines.push('文本：\n> ' + String(event.text).replace(/\n/g, '\n> '))
      for (const call of event.calls ?? []) {
        lines.push(`工具调用 \`${call.name}\`（call_id=${call.callId ?? '-'}）：`)
        lines.push('```json\n' + argsPretty(call.arguments) + '\n```')
      }
      if (!event.calls?.length && !event.text) lines.push('（空内容）')
      if (event.usage) lines.push('usage：`' + usageText(event.usage) + '`')
      return lines.join('\n')
    }
    case 'calls_parsed':
      return '解析工具调用：' + (event.calls ?? []).map(c => `${c.name}(args=${compact(c.args)}, plan=${compact(c.plan) ?? 'null'})`).join('；')
    case 'plan_update':
      return `清单更新：ok=${event.ok} reason=${event.reason ?? '-'} merged=${event.merged ?? '-'} revision=${event.revision ?? '-'} ledger=${compact(event.ledger)}`
    case 'route_decision':
      return `路由决定：${event.route}` + (event.tool ? ` tool=${event.tool} args=${compact(event.args)}` : '') +
        (event.targets ? ` targets=${compact(event.targets)}` : '') + (event.text ? ` text=${compact(event.text)}` : '') +
        (event.calls ? ` calls=${compact(event.calls)}` : '')
    case 'ground_result':
      return `UIA/定位返回：via=${event.via ?? '-'} blocked=${event.blocked} code=${event.code ?? '-'} reason=${event.reason ?? '-'} action=${compact(event.action)} → ${compact(event.resolvedAction)}` +
        (event.region ? ` region=${compact(event.region)}` : '') + (event.evidence ? ` evidence=${compact(event.evidence)}` : '')
    case 'action_attempt':
      return `即将执行动作（step=${event.step} frame=${event.frameId} grounding=${event.grounding ?? '-'}）：${compact(event.action)}` +
        `\n  原始规范化动作：${compact(event.proposed)}；guardRegions=${compact(event.regions)}`
    case 'action_error':
      return `动作失败/拦截：${event.code ?? '-'} kind=${event.kind ?? '-'} reason=${event.reason ?? '-'} detail=${event.detail ?? '-'}` + (event.region ? ` region=${compact(event.region)}` : '')
    case 'action_performed':
      return `执行器返回（step=${event.step}）：${compact(event.result)} action=${compact(event.action)}`
    case 'action_evidence':
      return `动作后证据：effect=${event.effect} scope=${event.scope} frame=${event.frameId}→${event.nextFrameId} task=${compact(event.task)} remaining=${compact(event.remaining)} evidence=${compact(event.evidence)}`
    case 'correction_decision':
      return `纠正：code=${event.code} attempt=${event.attempt}/${event.total} step=${event.steps ?? event.step} frame=${event.frameId ?? '-'}\n  发给模型的原因：${event.reason ?? ''}`
    case 'tool_result':
      return `回传模型的工具结果：${compact(event.result)}`
    case 'completion_check':
      return `完成检查：issue=${event.issue ?? '无'} ledgerPending=${event.ledgerPending} windowIssue=${compact(event.windowIssue)} taskIssue=${compact(event.taskIssue)} noActionQuestion=${event.noActionQuestion} doubtful=${event.doubtful} warned=${event.warned} message=${compact(event.message)}`
    case 'completion_recheck':
      return `完成复核抓帧：frame ${event.previousFrameId ?? '?'}→${event.frameId} foregroundChanged=${event.foregroundChanged}`
    case 'completion_recheck_evidence':
      return `完成复核证据：effect=${event.effect} scope=${event.scope}`
    case 'completion_decision':
      return `完成判定：${event.outcome}` + (event.issue ? ` issue=${event.issue}` : '') + (event.reason ? `\n  发给模型：${event.reason}` : '') + (event.message ? ` message=${compact(event.message)}` : '')
    case 'completion':
      return `本轮完成：status=${event.status} message=${compact(event.message)} steps=${event.steps} ledger=${compact(event.ledger)}`
    case 'end_detail':
      return `本轮结束：code=${event.code} phase=${event.phase} wasReady=${event.wasReady} message=${compact(event.message)}`
    case 'launch_attempt': return `启动尝试：target=${event.target} step=${event.step}`
    case 'launch_result': return `启动结果：target=${event.target} result=${compact(event.result)}`
    case 'launch_error': return `启动错误：target=${event.target} code=${event.code ?? '-'} detail=${event.detail ?? '-'}`
    case 'capture_error': return `抓帧失败：${event.message ?? ''}`
    case 'turn_start': return `回合开始 inherited=${event.inherited}`
    default: return `${event.type} ${compact(Object.fromEntries(Object.entries(event).filter(([k]) => !COMMON.has(k))))}`
  }
}

function fmtTrace(event) {
  const rest = Object.fromEntries(Object.entries(event).filter(([k]) => !COMMON.has(k)))
  return `[trace] ${event.type} ${compact(rest)}`
}

export function reportMarkdown(turns, files, { full = false, generatedAt = new Date().toISOString() } = {}) {
  const lines = []
  lines.push('# Skydive Self 诊断报告', '')
  lines.push(`- 生成时间：${generatedAt}`)
  lines.push(`- 来源：${files.map(f => '`' + f + '`').join('、')}`)
  lines.push(`- 回合数：${turns.length}（每条语音命令算一个 turn）`, '')

  const statuses = countBy(turns.map(t => t.summary.outcome?.status ?? 'no_outcome'))
  const routes = countBy(turns.flatMap(t => detailEvents(t, 'route_decision').map(e => e.route)))
  const codes = countBy(turns.flatMap(t => detailEvents(t, 'correction_decision').map(e => e.code)))
  const totals = turns.reduce((n, t) => {
    n.responses += t.summary.counts.responses; n.calls += t.summary.counts.toolCalls
    n.attempts += t.summary.counts.actionAttempts; n.errors += t.summary.counts.actionErrors
    n.corrections += t.summary.counts.corrections
    return n
  }, { responses: 0, calls: 0, attempts: 0, errors: 0, corrections: 0 })
  lines.push('## 总览', '')
  lines.push(`- 模型响应 ${totals.responses} 次，工具调用 ${totals.calls} 次，本地动作尝试 ${totals.attempts} 次，动作拦截/错误 ${totals.errors} 次，纠正 ${totals.corrections} 次。`)
  lines.push(`- 回合结束状态：${compact(statuses)}`)
  lines.push(`- 模型调用路由：${compact(routes)}`)
  lines.push(`- 纠正代码：${compact(codes)}`, '')

  for (const turn of turns) {
    const s = turn.summary
    const o = s.outcome
    lines.push(`### 命令 #${turn.commandSeq ?? '?'} · ${short(turn.runId)} · ${short(turn.turnId)} · ${turn.model ?? '?'}`, '')
    if (s.inherited) lines.push('- 本回合继承了未完成的清单/上下文。')
    lines.push(`- 用户命令：${s.command ? '“' + oneLine(s.command, 500) + '”' + (s.commandFinal === false ? '（ASR 临时识别，未收到定稿）' : '') : '（尚未收到 ASR 转写）'}`)
    lines.push(`- 结果：${o ? `**${o.status}** — ${oneLine(o.message, 500)}` : '（诊断中未看到完成/结束记录）'}`)
    lines.push(`- 耗时：${fmtSeconds(s.elapsedMs)}；模型响应 ${s.counts.responses}；工具调用 ${s.counts.toolCalls}；动作尝试 ${s.counts.actionAttempts}；拦截/错误 ${s.counts.actionErrors}；纠正 ${s.counts.corrections}`)
    if (s.ledger?.steps?.length) {
      const done = s.ledger.steps.filter(x => x.status === 'done').length
      lines.push(`- 清单：${done}/${s.ledger.steps.length} 完成；状态=${s.ledger.status ?? '-'}；goal=${oneLine(s.ledger.goal, 200)}`)
    }
    lines.push('')
    if (!s.responses.length) {
      lines.push('_没有 model_response 记录。_', '')
    } else {
      lines.push('| 响应 | 时间 | 模型发出 | 本地处理 |')
      lines.push('|---:|---:|---|---|')
      for (const r of s.responses) {
        lines.push(`| #${r.responseSeq ?? '?'} | ${fmtSeconds(r.t)} | ${cell(responseSummary(turn, r), 260)} | ${cell(r._handling || '（无后续记录）', 260)} |`)
      }
      lines.push('')
    }
    if (full) {
      lines.push('#### 详细时间线', '')
      for (const event of turn.events) {
        if (event.kind === 'meta') continue
        if (event.kind === 'trace') {
          if (event.type === 'turn_start') continue
          lines.push(`- \`${fmtSeconds(event.t)}\` ${fmtTrace(event)}`)
        } else {
          const text = fmtDetail(event)
          const indent = text.includes('\n') ? '\n' + text.split('\n').map(l => '  ' + l).join('\n') : ' ' + text
          lines.push(`- \`${fmtSeconds(event.t)}\` **${event.type}**${indent}`)
        }
      }
      lines.push('')
    }
  }
  return lines.join('\n') + '\n'
}

function parseArgs(argv) {
  const options = { files: [], full: false, json: false, last: null, turn: null, command: null, out: null }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--full') options.full = true
    else if (arg === '--json') options.json = true
    else if (arg === '--last') options.last = Number(argv[++i])
    else if (arg === '--turn') options.turn = argv[++i]
    else if (arg === '--command') options.command = Number(argv[++i])
    else if (arg === '--out') options.out = argv[++i]
    else if (arg.startsWith('--')) throw Error('Unknown option: ' + arg)
    else options.files.push(arg)
  }
  return options
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  let files = options.files
  if (!files.length) {
    const base = path.join(process.env.APPDATA ?? process.env.HOME ?? '.', 'skydive-self', 'diagnostics.jsonl')
    files = [base + '.1', base].filter(f => fs.existsSync(f))
    if (!files.length) {
      console.error('No diagnostics.jsonl found. Start the app with SKYDIVE_DIAGNOSTICS=1, run tasks, then retry.')
      process.exitCode = 1
      return
    }
  }
  let allEvents = []
  let bad = 0
  for (const file of files) {
    const parsed = parseDiagnostics(fs.readFileSync(file, 'utf8'))
    allEvents = allEvents.concat(parsed.events)
    bad += parsed.bad
  }
  let turns = groupTurns(allEvents)
  if (options.turn) turns = turns.filter(t => t.turnId.startsWith(options.turn) || t.taskId.startsWith(options.turn))
  if (Number.isFinite(options.command)) turns = turns.filter(t => t.commandSeq === options.command)
  if (Number.isFinite(options.last)) turns = turns.slice(-Math.max(0, options.last))
  if (options.json) {
    const json = {
      generatedAt: new Date().toISOString(), files, badLines: bad,
      turns: turns.map(t => ({ ...t.summary, events: t.events })),
    }
    const text = JSON.stringify(json, null, 2) + '\n'
    if (options.out) fs.writeFileSync(options.out, text, 'utf8')
    else process.stdout.write(text)
  } else {
    const text = reportMarkdown(turns, files, { full: options.full })
    if (options.out) { fs.writeFileSync(options.out, text, 'utf8'); console.log('Report written:', options.out) }
    else process.stdout.write(text)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
