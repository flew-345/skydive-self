import { parseLaunch } from './launch-request.mjs'
import { normalizeModelAction, actionFormatHint } from './model-action.mjs'

// Parse the envelope separately from deciding whether a task is new or edited.
// Never mutate a provider's message: the original can still be needed for replay.
export function parseToolRequest(call) {
  let args
  try {
    const raw = call.arguments
    args = typeof raw === 'string' ? JSON.parse(raw) :
      Array.isArray(raw) ? raw.slice() : raw && typeof raw === 'object' ? {...raw} : raw
  } catch { /* Invalid input goes to the existing format diagnostic. */ }
  // A malformed read must never become a click, keypress or launch.
  if(call.name==='look'){
    const {x,y,lookback,goal,answer}=args??{}
    args={action:'inspect',x,y,lookback,goal,answer}
  }
  if(Array.isArray(args?.plan)){
    delete args.plan
  }
  let correction='',goal='',answer='',note='',think=''
  if(args && typeof args==='object'){
    if(typeof args.goal==='string' && args.goal.length<=1200)goal=args.goal.trim()
    if(typeof args.answer==='string' && args.answer.length<=160)answer=args.answer.trim()
    if(typeof args.note==='string')note=args.note
    if(!note && args.action==='wait' && typeof args.text==='string')note=args.text
    if(typeof args.think==='string')think=args.think.trim().slice(0,900)
    delete args.note
    delete args.think
    delete args.goal
    delete args.answer
    delete args.feedback
    if(typeof args.correction==='string')correction=args.correction.trim().slice(0,160)
    delete args.correction
  }
  return { call, args, launch: parseLaunch(call.name, args), correction,goal,answer,note,think }
}

// Strip model annotations before validating executable fields. Deliberately
// leave unknown fields in place for the validator, including malformed evidence.
export function decodeAction(input) {
  const args = input && typeof input === 'object' && !Array.isArray(input) ? {...input} : input
  const inspectOnChange=args?.action==='click' && args.onChange==='inspect'
  if(args && typeof args==='object')delete args.onChange
  const reported=args?.confirmedStage, proof=args?.proof, expected=typeof args?.expected==='string'?args.expected.slice(0,120):''
  if(args && typeof args==='object'){
    delete args.confirmedStage
    delete args.proof
    delete args.expected
  }

  const rows=args?.observations, boundaryProof=args?.boundaryProof
  if(args && typeof args==='object'){
    delete args.observations
    delete args.boundaryProof
  }
  let evidence = ''
  if (args?.action==='done' && typeof args.evidence==='string') {
    evidence = args.evidence.trim().slice(0,200)
    delete args.evidence
  }
  const result = normalizeModelAction(args)
  return {result, inspectOnChange, reported, proof, expected, rows, boundaryProof, evidence,
    formatError: result.ok ? undefined : actionFormatHint(args)}
}
