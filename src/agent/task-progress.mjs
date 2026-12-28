import {StrokeStats,wantsDrawing} from './stroke-stats.mjs'
/** Per-task observations. Legacy text hints are not used to govern the live voice actor. */
const command = /^(?:请|你|帮我|给我|麻烦|能不能|可以|先|现在|依次|按顺序|分别|帮忙|一下|把|在|去|\s)*(?:打开|启动|点击|单击|双击|点一下|右击|右键|输入|键入|搜索|查找|滚动|下滑|上滑|关闭|切换|拖动|移动|按下|复制|粘贴|保存|播放|暂停|预览|新建|创建|填写|写入|进入|访问|搜一下|选择|导出|重命名|下载|调整|设置为)/
const question = /^(?:请问|告诉我|解释|怎么|如何|为什么|能否告诉我)|(?:怎么|如何|是什么意思|在哪里|是什么|有什么用|了[吗没]|的方法|的步骤|的快捷键|吗|呢)[？?。]*$/
export function requestsAction(text) {
  return !question.test(text) && (wantsDrawing(text) || command.test(text) || /^(?:请|帮我|麻烦|你|先)*把.{1,36}?(?:复制|粘贴|保存|打开)/.test(text) || /^(?:请|帮我)?在.{1,16}(?:里|中|上)(?:输入|点击|搜索|打开)/.test(text))
}

// Offline fallback only. Recognize explicit input sequences, never infer
// application state, destinations or search results from a key or label.
const rules = [
  [/^(?:换行|回车|按下?回车)/, '换行'],
  [/^(?:输入|键入|写入|填写|打字)/, '输入'],
  [/^复制/, '复制'], [/^粘贴/, '粘贴'], [/^保存/, '保存'],
  [/^(?:滚动|下滑|上滑|向[上下]滚)/, '滚动'],
  [/^(?:打开|启动)/, '打开']
]
function milestones(text) {
  // Split only at command boundaries. Keep literal text after "输入" intact.
  const parts = text.replace(/^(?:请|帮我|麻烦|你|先)*把.{1,36}?(复制|粘贴|保存|打开)/,'$1').replace(/^(?:请|帮我|麻烦|给我|先|现在|你|一下)+/,'')
    .replace(/^(打开|启动|进入)([^，。；、,]{1,24}?)(?:后)?(输入|键入|填写)/, '$1$2，$3')
    .split(/[，,、；;。\n]|然后|接着|最后|之后|(?:再|并且|并|接下来)(?=输入|填写|打开|换行|按|保存|复制|粘贴|滚动|启动)/)
  return parts.map(s => s.trim().replace(/^(?:请|帮我|先|再|并|之后|接下来)+/, ''))
    .map(s => rules.find(([pattern]) => pattern.test(s))?.[1]).filter(Boolean)
}

// Count only an explicit list. Never execute a click from transcript data or
// send the transcribed names as a tool result. A count alone cannot prove success.
function orderedClickCount(text) {
  const match = /(?:依次|按顺序|分别)(?:点击|单击|点一下|点)([^。！？；]+)/.exec(text)
  if (!match || question.test(text)) return 0
  const parts = match[1].split(/[、，,]/).map(s=>s.trim())
  const stop = parts.findIndex(s=>/^(?:共[一二三四五六七八九十0-9]|全部|最后|接着|然后|点完|就|完成|再|不要|别|只|每)/.test(s))
  const items = stop < 0 ? parts : parts.slice(0,stop)
  return items.length>=3 && items.length<=20 && items.every(s=>s.length>0 && s.length<=10) ? items.length : 0
}

function evidence(action) {
  const {name, key} = action
  if (name === 'launch') return [['打开']]
  if (name === 'type') return action.text.split(/(\r\n|\r|\n)/).filter(Boolean)
    .map(s => /^[\r\n]/.test(s) ? ['换行'] : ['输入'])
  if (name === 'drag' || name === 'scroll') return [['滚动']]
  if (name === 'key') {
    const keys = {ENTER:['换行'], 'SHIFT+ENTER':['换行'], 'CTRL+C':['复制'],
      'CTRL+V':['粘贴','输入'], 'CTRL+S':['保存'], PAGEUP:['滚动'], PAGEDOWN:['滚动']}
    return [keys[key] ?? []]
  }
  if (name === 'click') return [[action.target].filter(t=>['保存','复制','粘贴'].includes(t))]
  return [[]]
}

import {WorkState} from './work-state.mjs'
export class TaskProgress {
  work=new WorkState()
  // Only legacy text clients use the action-category history.
  strokeStats = new StrokeStats()
  history = []
  pending = []
  last = null
  warned = false
  rejected = false
  failures = []
  replans = 0
  stalled = 0
  idle = 0
  clicks = 0

  launches = []
  activeSteps = 0
  reviewedAt = -1
  reviewCount = 0

  launch(remaining, name='') {
    this.launches.push(name)
    this.record({name:'launch'}, 'changed')
    if(this.semantic){
      if(remaining?.trim())this.work.setOpen([remaining.trim()])
      return
    }
    if (!this.work.criteria.length && remaining?.trim()) {
      const steps = milestones(remaining)
      this.pending.push(...(steps.length ? steps : ['后续操作']))
    }
  }

  record(action, effect) {
    this.strokeStats.record(action,effect)
    const passive = ['move','wait'].includes(action.name)
    this.idle = passive && effect === 'unchanged' ? this.idle + 1 : 0
    if (passive && this.last) {
      if (action.name === 'wait' && effect === 'changed') {
        this.last.effect = effect
        this.stalled = 0
      }
      return
    }
    if (action.name === 'wait') return
    const {name, key} = action
    if (name === 'click') this.clicks++
    this.last = {name, effect, invisible: name === 'move' || key === 'CTRL+C'}
    if (!passive) {
      this.rejected = false
      if(name !== 'launch') this.activeSteps++
    }
    if(!this.semantic && !this.work.criteria.length)for (const options of evidence(action)) {
      this.history.push(options)
      if ((!passive && this.pending[0] === '后续操作') || options.includes(this.pending[0])) this.pending.shift()
    }
    if (effect === 'changed' || this.last.invisible) {
      this.stalled = 0
      this.warned = false
    } else if (effect === 'unchanged') this.stalled++
  }

  // A confirmed window only proves an app opened. Treat other outcomes as
  // separate work, even when the provider omitted its 'remaining' field.
  launchOnly(goal) {
    if (!this.launches.length || this.activeSteps) return false
    return !this.onlyLaunch(goal,this.launches)
  }
  onlyLaunch(goal,targets) {
    const clean = s=>s.normalize('NFKC').toLowerCase().replace(/[\s，、。,.！!]/gu,'')
      .replace(/^(?:请|你|帮我|麻烦|给我|先|现在|一下|打开|启动|进入|把)+/,'').replace(/(?:打开|一下|就行|即可)$/,'')
      .replace(/默认浏览器|网页浏览器/g,'浏览器')
    return !!goal && clean(goal)===targets.map(clean).join('')
  }

  // Local hints can request a fresh look. They don't prescribe a path or require
  // an empty metadata array to accept a later, concrete observation.
  assessFinish(goal,evidence){
    const total=this.activeSteps+this.launches.length
    const open=this.work.openGoals
    const current=open?.revision===this.work.revision && open.at===this.work.observation
    const reviewed=this.reviewedAt===total
    const supported=!!evidence.trim() && !/^(?:任务|操作)?已?(?:完成|成功|完成了)[。！!]*$/.test(evidence.trim())
    const launchGap=this.launchOnly(goal)
    const remaining=this.remaining(goal)
    let issue=this.issue(goal,supported)
    const repeat=reviewed && this.reviewEvidence===evidence.trim()
    if(total && supported && !this.rejected && !this.work.pending.length){
      // A fresh observation can resolve a discrepancy even when the model
      // left an older progress note untouched.
      const reconciled=reviewed && !repeat && (!launchGap || this.reviewEvidence ||
        (current && !open.items.length) || this.work.observations.at(-1)?.action!=='launch')
      if((!launchGap && !remaining.length) || reconciled)issue=''
    }
    if(current && open.items.length && total && (!reviewed || repeat || !supported))
      issue='之前仍有未完成的要求，请核对是否已经达到。'
    if(total && goal && !supported && !issue && !this.onlyLaunch(goal,this.launches))
      issue='请核对用户要求和实际结果。'
    return {issue,total,remaining,supported,reviewed,launchGap}
  }
  beginReview(total,evidence){
    this.reviewedAt=total
    this.reviewEvidence=evidence.trim()
    this.warned=true
    this.reviewCount++
  }
  reviewNeeded(goal) {
    const total=this.activeSteps+this.launches.length
    return total>0 && this.reviewedAt!==total && !!this.issue(goal)
  }
  remaining(goal) {
    if(this.semantic){
      const open=this.work.openGoals
      return open?.revision===this.work.revision?open.items:[]
    }
    if(this.work.criteria.length)return this.work.pending
    const note=this.work.openGoals
    if(note?.revision===this.work.revision && note.at===this.work.observation)return note.items
    // Once the user has revised a task, old command words cannot reinstate
    // superseded requirements. Omni updates the remaining goals from context.
    if(this.work.revision>0){
      const open=this.work.openGoals
      return open?.revision===this.work.revision ? open.items : []
    }
    const steps = requestsAction(goal) ? milestones(goal) : []
    // A single command can have several valid ways of carrying it out.
    if (steps.length < 2 && !['输入','滚动','打开','复制','粘贴','保存'].includes(steps[0]))
      return this.pending.length || !this.launchOnly(goal) ? this.pending : ['核对启动后的最终目标']
    let i = 0
    for (const options of this.history) if (options.includes(steps[i])) i++
    const rest = steps.slice(i)
    const pending = rest.length >= this.pending.length ? rest : this.pending
    if (!pending.length && this.launchOnly(goal)) return ['核对启动后的最终目标']
    return pending
  }

  issue(goal, verified=false) {
    if(this.work.criteria.length)return this.work.pending.length?'仍有目标待核实。':''
    if (this.rejected) return '上次操作未执行，请检查参数或目标。'
    if (!this.last) return requestsAction(goal) ? '本轮尚未执行操作。' : ''
    const expected = this.work.revision ? 0 : orderedClickCount(goal)
    if (this.clicks < expected) return '顺序点击仅执行了 '+this.clicks+'/'+expected+' 次，请核对遗漏项。'
    const rest = this.remaining(goal)
    if (rest.length) return '尚未确认后续步骤：' + rest.slice(0,6).join('、') + '。'
    if (this.last.invisible) return ''
    if (this.last.effect === 'unchanged') return '尚未观察到预期变化。'
    if (this.last.effect === 'unknown' && this.last.name === 'click' && goal && !verified)
      return '尚未确认目标页面发生变化。'
    return ''
  }
}
