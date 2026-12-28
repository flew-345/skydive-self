import {changedFraction, staleTarget} from '../agent/work-state.mjs'
import {iconKind, nearbyMark} from '../native/icon-vision.mjs'
import {canCompare} from './comparison.mjs'

// A miss can refine a subsequent proposal only. Neither helper issues input.
export function refinementFor({last, job, frame, current, action}) {
  const work = job.task.work
  const sameView=!!(last && last.job===job && last.revision===work.revision &&
    last.observation===work.observation && last.foreground===current.foreground &&
    last.generation===current.visualGeneration && last.id===current.id &&
    last.sample && current.sample && Math.abs(last.x-action.x)<=1 && Math.abs(last.y-action.y)<=1 &&
    changedFraction(last,current,action)===0 && !staleTarget(frame,current,action))
  const exact=sameView && last.button===action.button && last.target===action.target && last.icon===action.icon
  // DeepSeek can change the target wording while pointing at the same spot.
  // The extended path must match all three observations, even on a fresh call.
  return exact || (sameView && last.mark && iconKind(action)===last.mark.label &&
    canCompare(action) && (current.visualTime??current.time)>=last.at &&
    (current.visualTime??current.time)-last.at<=12000 ? last.mark:false)
}

export function recordMiss({job, action, before, next, proposal, drift, effect, local, grounding, historyEnabled, log}) {
  const work = job.task.work
  const miss=action.name==='click' && effect==='unchanged' && local!=='changed' &&
    !drift && before.foreground===next.foreground && before.visualGeneration===next.visualGeneration?
    {job:job,revision:work.revision,observation:work.observation+1,foreground:next.foreground,id:next.id,
      generation:next.visualGeneration,sample:next.sample,target:action.target,icon:action.icon,
      button:action.button,x:proposal.x,y:proposal.y,at:next.visualTime??next.time}:undefined
  if(miss && historyEnabled && canCompare(action) &&
     ['coordinates','unavailable','empty','model','partial'].includes(grounding)){
    const mark=nearbyMark(before,next,action)
    if(mark){
      miss.mark=mark
      log('nearby_mark',{label:mark.label,pointX:mark.x,pointY:mark.y,
        beforeId:before.frameId,afterId:next.frameId,distance:mark.distance})
    }
  }
  return miss
}
