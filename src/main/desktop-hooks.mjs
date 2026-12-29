import {perform} from './desktop.mjs'
import {prepareRail} from './prepare-click.mjs'
import {visionHooks} from './vision-hooks.mjs'
import {clickTrace} from './click-trace.mjs'

// Build fresh hooks for each turn. Resolve the controller at dispatch time:
// a resumed voice turn can outlive its first controller.
export function desktopHooks(options) {
  const {owner, feed, runtime, pointer}=options
  const trace=clickTrace(options)
  return {
    ...visionHooks(options,trace),
    log:trace.log,
    act: (action, frame, via, proposal, onCommit) => perform(action, frame, {
      ...runtime(),
      pointer, onCommit, via, proposal,
      diagnostic:info=>owner().log('input_result',{...info,action:action.name,
        ...(action.name==='key'?{kind:action.key.toLowerCase().replaceAll('+','_')}:{})}),
      interrupted:()=>owner().job.authority.interrupted(owner()),
      prepareRail:via==='track-visual' && action.button!=='right' && action.count!==2
        ? point=>prepareRail(point,frame,()=>feed.read(feed.sequence),trace.event):undefined,
      trace:data=>trace.input(frame,via,data)
    })
  }
}
