// R2 compatibility policy. Observation, last dispatch and model evidence are
// distinct inputs. This module never changes task state or requests a new frame.
// A later change to completion semantics can be replayed without a live provider.
export function assessCompletion(task, {goal, claim, evidence, explicit, identifying, cleanResult}) {
  const summary=claim.replace(/[。！!，,\s]/g,'')
  const bare=!summary || /^(?:好的)?(?:任务|操作)?(?:已经|已)?(?:完成|成功|搞定|好了|完成了)$/.test(summary)
  const doubtful=/无法确认|不能确定|不确定|没能|未完成|尚未|没有成功|失败|无法继续|没听清/.test(claim)
  const remaining=task.remaining(goal)
  const previous=task.dialogueReview
  const reviewed=previous?.at===task.work.observation && previous.version===task.work.revision
  const actionTaken=task.activeSteps+task.launches.length>0
  const last=task.work.observations.at(-1)
  const weak=task.last?.effect==='unchanged'&&!task.last?.invisible || last?.local==='unchanged'
  // A pre-edit click does not establish that the latest request was met.
  // Give the actor a fresh view once. No extra action or approval is required.
  const justEdited=task.work.spokenEditAt!=null && !task.work.lastWindow &&
    previous?.version!==task.work.revision && !reviewed
  const uncertain=justEdited||identifying||!actionTaken||task.rejected||bare||doubtful||remaining.length||weak
  const duplicate = !!(cleanResult && reviewed && weak &&
    previous.claim?.replace(/[。！!，,\s]/g,'') === summary)
  return {
    bare, duplicate, justEdited, actionTaken,
    reason: remaining.length ? 'pending' : weak ? 'effect' : 'finish',
    check:{pending:remaining.length, hasText:!bare, uncertain:!!uncertain, reason:justEdited?'revision':undefined},
    decision:{reviewed, actionTaken, explicit, hasEvidence:!!evidence&&!bare&&!doubtful,
      rejected:task.rejected, needsReview:!!uncertain}
  }
}
