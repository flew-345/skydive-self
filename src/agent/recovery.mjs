const groups = {
  execution: ['input'],
  parameters: ['invalid_parameters','tool_format','multiple_actions','launch_format'],
  location: ['label_unresolved','label_mismatch','slider_conflict','uia_blocked','missing_label','uncertain_target'],
  effect: ['repeat_unchanged','stalled','repeat_point'],
  planning: ['boundary_blocked','duplicate_launch','repeat_resume','repeat_review','repeat_stroke']
}
export function category(code) {
  return Object.keys(groups).find(k=>groups[k].includes(code)) ?? 'guard'
}

export function diagnose(a) {
  const axes = a.name==='drag' ? ['x','y','toX','toY'] :
    ['move','click'].includes(a.name) || (a.name==='scroll' && (a.x!==undefined || a.y!==undefined)) ? ['x','y'] : []
  for(const key of axes) {
    const v=a[key]
    const error=v==null?'missing':Array.isArray(v)?'array':!Number.isFinite(v)?'type':v<0||v>1000?'range':''
    if(error) return {detail:key.toLowerCase()+'_'+error,
      hint:key+' 必须是 0 到 1000 的单个数字。根据截图重新估算，不用像素值，不要填数组。'}
  }
  if(a.name==='click'){
    if(![undefined,'left','right'].includes(a.button))return {detail:'button',hint:'button 只能是 left 或 right。'}
    if(![undefined,1,2].includes(a.count))return {detail:'count',hint:'count 只能为 1 或 2。'}
    if(a.percent!==undefined && (!Number.isFinite(a.percent)||a.percent<0||a.percent>100||a.button==='right'||a.count===2))
      return {detail:'percent',hint:'percent 只用于滑块左键单击，填 0 到 100 的数字。'}
    return {detail:'target',hint:'target 为最多 120 字的控件标签。'}
  }
  const hint={scroll:'dx、dy 在 -1000 到 1000 之间，至少一个非零。',wait:'ms 为 0 到 5000 的整数。',
    type:'text 为 1 到 4000 字的字符串。',draw_path:'points 为 2 到 48 个 [x,y] 数字对。'}
  return {detail:'value',hint:hint[a.name]??'请检查当前动作的参数。'}
}

export function remember(task,code,strategy,action,detail) {
  const entry={kind:category(code),code,strategy,action,detail}
  task.failures.push(entry)
  if(task.failures.length>8)task.failures.shift()
  return entry
}

export function recoveryContext(task,goal) {
  return {pending:task.remaining(goal).slice(0,6),drawing:task.strokeStats.describe(),
    recentFailures:task.failures.slice(-4)}
}

export const redirect='核对原目标与已完成部分，放弃反复失败的操作。根据画面选另一入口、悬停查看提示、滚动或使用允许的快捷键。不要重复提交、输入或重开应用，不要绕过校验。目标不唯一或仍无把握时用 ask 说明具体卡点。'
