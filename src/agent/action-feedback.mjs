// The caller owns the dispatch receipt. Only the actual point may be used
// for subsequent image samples. Never treat it as proof of a successful click.
export function reconcileContact(action, proposal, sent, bounds) {
  if (action.name !== 'click' || !sent?.sentPoint) return {action}
  const {sentPoint, cursor} = sent
  const contact = {aim:{x:proposal?.x,y:proposal?.y}, sentPoint, cursor}
  const dx = sentPoint.x - bounds.x
  const dy = sentPoint.y - bounds.y
  const w = bounds.width - 1
  const h = bounds.height - 1
  if (Math.round(w*action.x/1000) === dx && Math.round(h*action.y/1000) === dy)
    return {action, contact}
  return {action:{...action, x:dx*1000/w, y:dy*1000/h}, contact}
}

// One writer for the observation clock, last effective input and action history.
// wait/move deliberately keep R2's separate observation and active-step counts.
export function recordObservation(task, {action, mutating, expected, effect, local, windowChanged}) {
  const {work} = task
  if (mutating) task.point = action.name==='draw_path'?action:{name:action.name, x:action.x, y:action.y}
  work.dispatched(action)
  task.work.observe(expected || action.target || action.name,effect)
  work.recordEffect(action.name,effect,local,windowChanged)
  task.record(action, effect)
}

export function actionFeedback({action, steps, grounding, effect, local, drift, feedbackWindow,
  drawing, mark, remaining, last, stalled, idle, staticMs}) {
  const outcome = { ok:true, step:steps, grounding, effect,drawing:drawing,
    screenChanged:effect === 'unknown' ? undefined : effect === 'changed' }
  if(feedbackWindow){
    const {status,ms,stable}=feedbackWindow
    outcome.observation={status,elapsedMs:ms,quietMs:stable}
  }
  if(action.name==='click'){
    outcome.dispatchedPoint={x:Math.round(action.x),y:Math.round(action.y)}
    if(mark)outcome.nearbyShape='此次落点未见明显变化。前后画面在全屏约 ('+
      Math.round(mark.x)+','+Math.round(mark.y)+') 都有相似图形 '+mark.label+
      '，与落点不同。图形相似，归属未确认。'
  }
  if(drift)outcome.duringDecision=drift
  if(local) outcome.localPixels=local
  if (remaining.length) {
    outcome.pending = remaining.slice(0,6)
  }
  if (last?.effect === 'unchanged' && !last.invisible)
    outcome.hint = '上次输入前后的采样未见明显变化。'
  if(stalled>=3 || idle>=4){
    outcome.inactiveMs=Math.round(staticMs)
    outcome.hint='连续多次采样画面接近。请结合目标和已有尝试自行判断下一步。'
  }
  return outcome
}
