import test from 'node:test'
import assert from 'node:assert/strict'
import { TaskLedger, normalizePlan } from '../src/agent/task-ledger.mjs'

test('a ninth step added with a partial plan cannot disappear behind the display limit', () => {
  const ledger = new TaskLedger()
  const steps = Array.from({length:8}, (_,i) => '步骤' + i)
  ledger.updatePlan({goal:'安排',steps,done:[0,1,2,3,4,5,6]})
  ledger.updatePlan({goal:'安排并复核',steps:['步骤7','复核'],done:[0]})
  assert.equal(ledger.isComplete(),false)
  assert.equal(ledger.active,8)
  assert.equal(ledger.context().steps[8].text,'复核')
  assert.equal(ledger.updatePlan({done:[9]}).ok,false)
  assert.equal(ledger.updatePlan({done:[8]}).ok,true)
  assert.equal(ledger.isComplete(),true)
})

test('stable IDs distinguish repeated labels, aliases and explicit revisions', () => {
  const ledger = new TaskLedger()
  const goal = '安排'
  ledger.updatePlan({goal,steps:['打开记事本','下一步','下一步']})
  ledger.updatePlan({goal,steps:['启动记事本','下一步','下一步'],done:[0,1]})
  assert.equal(ledger.active,2)
  ledger.updatePlan({goal,steps:[{id:2,text:'进入末页'}]})
  assert.deepEqual(ledger.steps.map(s=>s.id),[0,1,2])
  assert.equal(ledger.steps[2].text,'进入末页')
  ledger.updatePlan({done:[2]})
  assert.ok(ledger.isComplete())
})

test('rejects over-capacity plans atomically without advancing existing progress', () => {
  const ledger = new TaskLedger()
  const steps = Array.from({length:60}, (_,i) => '步骤' + i)
  ledger.updatePlan({goal:'整理',steps})
  const before = ledger.snapshot()
  assert.equal(ledger.updatePlan({goal:'整理',steps:['步骤0','新任务'],done:[0]}).reason,'plan_capacity')
  assert.equal(ledger.updatePlan(JSON.stringify({goal:'整理',steps:[...steps,'新任务']})).reason,'plan_capacity')
  assert.deepEqual(ledger.snapshot(),before)
})

test('normalizes a task checklist and derives the active step', () => {
  assert.equal(normalizePlan({ goal: '' , steps: ['a'] }), null)
  assert.equal(normalizePlan({ goal: '关闭应用', steps: [] }), null)
  const plan = normalizePlan({ goal: ' 关闭后台应用 ', steps: ['找到入口', '关闭', '确认'], active: 9, done: [0] })
  assert.deepEqual(plan.goal, '关闭后台应用')
  assert.deepEqual(plan.steps, ['找到入口', '关闭', '确认'])
  assert.equal(plan.active, 1)
  assert.deepEqual([...plan.done], [0])
})

test('ledger revisions update statuses and can be reset for a new task', () => {
  const seen = []
  const ledger = new TaskLedger({ onChange: snapshot => seen.push(snapshot) })
  assert.equal(ledger.updatePlan({ goal: '打开设置', steps: ['打开', '进入网络', '关闭'] }).ok, true)
  assert.deepEqual(ledger.snapshot().steps.map(x => x.status), ['active', 'pending', 'pending'])
  assert.equal(ledger.updatePlan({ goal: '不是网络，是蓝牙', steps: ['打开', '进入蓝牙', '关闭'], active: 1, done: [0] }, { allowReplace: true }).ok, true)
  assert.equal(ledger.revision, 2)
  assert.deepEqual(ledger.snapshot().steps.map(x => x.text), ['打开', '进入蓝牙', '关闭'])
  assert.deepEqual(ledger.snapshot().steps.map(x => x.status), ['done', 'active', 'pending'])
  ledger.pause('等待用户确认')
  assert.equal(ledger.status, 'paused')
  ledger.reset()
  assert.equal(ledger.hasPlan(), false)
  assert.equal(seen.at(-1).hasPlan, false)
})

test('accepts common model plan variants without dropping the checklist', () => {
  const plan = normalizePlan({
    objective: '关闭应用', current: '关闭',
    steps: [{ text: '找到入口' }, { title: '关闭' }, { name: '确认' }],
    completed: [{ text: '找到入口' }],
  })
  assert.equal(plan.goal, '关闭应用')
  assert.deepEqual(plan.steps, ['找到入口', '关闭', '确认'])
  assert.equal(plan.active, 1)
  assert.deepEqual([...plan.done], [0])
})

test('unrelated speech or an addendum merges instead of dropping unfinished task steps', () => {
  const ledger = new TaskLedger()
  ledger.updatePlan({ goal: '打开浏览器并搜索', steps: ['打开浏览器', '输入搜索词', '回车搜索'], active: 1, done: [0] })
  ledger.updatePlan({ goal: '把浏览器全屏', steps: ['切换到全屏'], active: 0 })
  assert.equal(ledger.goal, '打开浏览器并搜索')
  assert.deepEqual(ledger.snapshot().steps.map(x => x.text), ['打开浏览器', '输入搜索词', '回车搜索', '切换到全屏'])
  assert.equal(ledger.isComplete(), false)
  assert.equal(ledger.snapshot().steps.find(x => x.text === '切换到全屏').status, 'pending')
})
