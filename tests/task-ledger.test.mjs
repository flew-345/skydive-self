import test from 'node:test'
import assert from 'node:assert/strict'
import { TaskLedger, normalizePlan } from '../src/agent/task-ledger.mjs'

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
