const $ = id => document.getElementById(id)
let lastKey = ''
const statusLabels = {
  in_progress: '进行中', revising: '修订中', paused: '已暂停', done: '已完成',
  unverified: '待确认', needs_input: '需要你确认', idle: '',
}
function render(snapshot) {
  if (!snapshot?.hasPlan) return
  const key = JSON.stringify(snapshot)
  if (key === lastKey) return
  lastKey = key
  $('goal').textContent = snapshot.goal
  $('revision').textContent = '第 ' + snapshot.revision + ' 版'
  $('status').textContent = statusLabels[snapshot.status] || ''
  $('card').dataset.status = snapshot.status
  $('detail').hidden = !snapshot.detail
  $('detail').textContent = snapshot.detail || ''
  const list = $('steps')
  list.textContent = ''
  const total = snapshot.steps.length
  const start = Math.max(0, Math.min(total - 8, (snapshot.active ?? total) - 2))
  if (total > 8) $('revision').textContent = (start + 1) + '–' + (start + 8) + ' / ' + total
  snapshot.steps.slice(start, start + 8).forEach(step => {
    const item = document.createElement('li')
    item.dataset.status = step.status
    const mark = document.createElement('span')
    mark.className = 'mark'
    mark.textContent = step.status === 'done' ? '✓' : step.status === 'active' ? '●' : ''
    const text = document.createElement('span')
    text.className = 'text'
    text.textContent = step.text
    item.append(mark, text)
    list.append(item)
  })
}
window.onChecklist(render)
