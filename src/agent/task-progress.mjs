/** Per-utterance evidence. Speech hints can veto completion, never generate actions. */
const command = /^(?:请|你|帮我|给我|麻烦|能不能|可以|先|现在|依次|按顺序|分别|帮忙|一下|把|在|去|\s)*(?:打开|启动|点击|单击|双击|点一下|右击|右键|输入|键入|搜索|查找|滚动|下滑|上滑|关闭|切换|拖动|移动|按下|复制|粘贴|保存)/
const question = /^(?:请问|告诉我|解释|怎么|如何|为什么|能否告诉我)|(?:怎么|如何|是什么意思|在哪里|是什么|有什么用|了[吗没]|的方法|的步骤|的快捷键|吗|呢)[？?。]*$/
export function requestsAction(text) {
  return !question.test(text) && (command.test(text) || /^(?:请|帮我)?在.{1,16}(?:里|中|上)(?:输入|点击|搜索|打开)/.test(text))
}

const rules = [
  [/^(?:换行|回车|按下?回车)/, '换行'],
  [/^(?:输入|键入|写入|填写|打字)/, '输入'],
  [/^(?:搜索|搜一下|查找)/, '搜索'],
  [/^复制/, '复制'], [/^粘贴/, '粘贴'], [/^保存/, '保存'],
  [/^(?:点击|双击|单击|右击|点一下)/, '点击'],
  [/^(?:滚动|下滑|上滑|向[上下]滚)/, '滚动'],
  [/^(?:打开|启动|进入)/, '打开'],
]
function milestones(text) {
  const parts = text.replace(/^(打开|启动)([^，。；、,]{1,16}?)(?:后)?(输入|键入|搜索|点击)/, '$1$2，$3').split(/[，,、；;。\n]|然后|接着|最后|再(?=输入|打开|点|搜索|换行|按|保存)|并(?=输入|打开|点|搜索|保存)/)
  return parts.map(s => s.trim().replace(/^(?:请|帮我|先|再|并|之后|接下来)+/, ''))
    .map(s => rules.find(([pattern]) => pattern.test(s))?.[1]).filter(Boolean)
}

// Count only an explicit list. Never execute a click from transcript data or
// send the transcribed names as a tool result. A count alone cannot prove success.
function orderedItems(text) {
  const match = /(?:依次|按顺序|分别)(?:点击|单击|点一下|点)([^。！？；]+)/.exec(text)
  if (!match || question.test(text)) return []
  const parts = match[1].split(/[、，,]/).map(s=>s.trim())
  const stop = parts.findIndex(s=>/^(?:共[一二三四五六七八九十0-9]|全部|最后|接着|然后|点完|就|完成|再|不要|别|只|每)/.test(s))
  const items = stop < 0 ? parts : parts.slice(0,stop)
  return items.length>=3 && items.length<=60 && items.every(s=>s.length>0 && s.length<=10) ? items : []
}

// A transcription may veto a repeat, never generate a click. Only apply to
// an explicit, distinct list and a preceding UIA match with a visible effect.
export function repeatedOrderedClick(goal, trail, action) {
  if (action.name !== 'click' || !action.target) return false
  const items = orderedItems(goal)
  if (!items.includes(action.target) || new Set(items).size !== items.length) return false
  return trail.some(item => item.name === 'click' && item.target === action.target &&
    item.effect === 'changed' && item.evidence !== 'scene' && ['label','unique-label'].includes(item.grounding))
}

function evidence(action) {
  const {name, key, target = ''} = action
  if (name === 'launch') return [['打开']]
  if (name === 'type') return action.text.split(/(\r\n|\r|\n)/).filter(Boolean)
    .map(s => /^[\r\n]/.test(s) ? ['换行'] : ['输入'])
  if (name === 'drag' || name === 'scroll') return [['滚动']]
  if (name === 'key') {
    const keys = {ENTER:['换行','搜索','打开'], 'SHIFT+ENTER':['换行'], 'CTRL+C':['复制'],
      'CTRL+V':['粘贴','输入'], 'CTRL+S':['保存'], PAGEUP:['滚动'], PAGEDOWN:['滚动']}
    return [keys[key] ?? []]
  }
  if (name === 'click') return [['点击','打开',...['保存','复制','粘贴','搜索'].filter(s => target.includes(s))]]
  return [[]]
}

export class TaskProgress {
  // Keep action categories only. A delayed final transcript can re-evaluate the history.
  history = []
  pending = []
  last = null
  warned = false
  rejected = false
  stalled = 0
  idle = 0
  clicks = 0

  launch(remaining) {
    this.record({name:'launch'}, 'changed')
    if (remaining?.trim()) {
      const steps = milestones(remaining)
      this.pending.push(...(steps.length ? steps : ['后续操作']))
    }
  }

  record(action, effect, result={}) {
    const scope=typeof result==='string'?result:result?.scope
    const passive = ['move','wait'].includes(action.name)
    this.idle = passive && effect === 'unchanged' ? this.idle + 1 : 0
    if (passive && this.last) {
      if (action.name === 'wait' && effect === 'changed' && !(scope === 'scene' && this.last.name === 'click')) {
        this.last.effect = effect
        this.last.scope = scope ?? this.last.scope
        this.last.weak = false
        this.stalled = 0
      } else if (action.name === 'wait') {
        this.stalled++
      }
      return
    }
    if (action.name === 'wait') return
    const {name, key} = action
    if (name === 'click') this.clicks++
    const weak = name === 'click' && effect === 'changed' && scope === 'scene'
    this.last = {name, effect, scope:scope ?? 'none', invisible: name === 'move' || key === 'CTRL+C', weak}
    if (!passive) this.rejected = false
    for (const options of evidence(action)) {
      this.history.push(options)
      if ((!passive && this.pending[0] === '后续操作') || options.includes(this.pending[0])) this.pending.shift()
    }
    if ((effect === 'changed' && !weak) || this.last.invisible) {
      this.stalled = 0
      this.warned = false
    } else if (effect === 'unchanged' || weak) this.stalled++
  }

  remaining(goal) {
    const steps = requestsAction(goal) ? milestones(goal) : []
    // A single command can have several valid ways of carrying it out.
    if (steps.length < 2 && !['输入','滚动','打开','复制','粘贴','保存'].includes(steps[0])) return this.pending
    let i = 0
    for (const options of this.history) if (options.includes(steps[i])) i++
    const rest = steps.slice(i)
    return rest.length >= this.pending.length ? rest : this.pending
  }

  issue(goal) {
    if (this.rejected) return '上次操作未执行，请检查参数或目标。'
    if (!this.last) return requestsAction(goal) ? '本轮尚未执行操作。' : ''
    const expected = orderedItems(goal).length
    if (this.clicks < expected) return '顺序点击仅执行了 '+this.clicks+'/'+expected+' 次，请核对遗漏项。'
    const rest = this.remaining(goal)
    if (rest.length) return '尚未确认后续步骤：' + rest.slice(0,6).join('、') + '。'
    if (this.last.invisible) return ''
    if (this.last.effect === 'unchanged') return '尚未观察到预期变化。'
    if (this.last.effect === 'unknown' && this.last.name === 'click' && requestsAction(goal))
      return '尚未确认点击后的画面变化。'
    if (this.last.weak)
      return '只观察到目标区域以外的变化，尚未确认点击命中目标。'
    return ''
  }
}
