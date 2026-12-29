import { contactObservation } from './click-memory.mjs'

// Snapshot at request time. Do not retain an executable frame or any native
// handles inside the outgoing task description.
export function decisionContext(job, frame, {semantic, pendingVoiceEdit, current, waiting, readScope}) {
  const scope=semantic&&!pendingVoiceEdit&&readScope
  const state = semantic ? job.contextMemory.project(job,scope?.kind) : job.context()
  if(scope?.justWaited){
    delete state.recent
    delete state.receipts
    delete state.work.observed
  }
  if (semantic) {
    const revision = job.task.work.revision
    const change = job.contextMemory.windowEvidence(frame, revision)
    if (change) state.windowTransition = change
    const recent = !scope && job.contextMemory.clicks.view(frame, revision)
    if (recent) {
      state.recentClicks = recent
      state.contactObservation = contactObservation(recent)
    }
  }
  const mode = pendingVoiceEdit ? 'edit' : scope?.kind==='review' ? 'review' : job.active ? 'current' :
    current?.uncertain ? 'uncertain' : waiting && waiting === current ? 'question' : 'new'
  return {state, spoken:job.contextMemory.spoken(), mode}
}
