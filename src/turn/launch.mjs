import { linkProgress } from './transport.mjs'
import { interruptedAction, unsent } from './recovery.mjs'

// Application launches use the same task authority and handoff checks as desktop input.
export async function launchSequence(turn, requests) {
  if (requests.reduce((n,r)=>n+r.launch.targets.length,0)>6) return turn.stopFor('launch_limit','一次请打开不超过六个应用')
  turn.phase = 'acting'
  for (const {call, launch} of requests) {
    const results = []
    for (const [index,name] of launch.targets.entries()) {
      if (turn.holding && !await turn.waitForSpeech(turn.speechWait.quick)) return
      if(turn.pendingControl)return turn.applyControl()
      turn.timeout(22000)
      turn.hooks.caption?.('正在打开' + name + '…')
      let result
      try {
        const receipt=turn.job.authority.send(turn,call,{name:'launch',target:name},{index})
        if(receipt.reason)return unsent(turn, receipt,call)
        turn.job.contextMemory.clicks.clear()
        result=await receipt.result
        if(result?.interrupted)return interruptedAction(turn, call,'launch',true)
        if(turn.phase!=='closed')turn.log('action_feedback',{action:'launch',requestId:receipt.requestId,effect:result?.ok?'changed':'unknown'})
      }
      catch { return turn.stopFor('launch_focus','前台已切换，后续步骤已暂停') }
      if (turn.phase === 'closed') return
      if (!result?.ok) turn.log('launch_failed',{reason:/未找到/.test(result?.reason)?'not_found':/未确认/.test(result?.reason)?'not_active':'other'})
      if(!result?.ok && turn.semantic && /未找到/.test(result?.reason)){
        turn.inFlight=false
        return turn.askFor('launch_missing','没有找到「'+name+'」。它显示的名称是什么，或者可以从哪里打开？',[call])
      }
      if (!result?.ok) return turn.stopFor('launch_failed',result?.reason || '未确认目标应用，已停止后续操作。')
      const next = await turn.nextFrame()
      if (!next || turn.phase === 'closed') return
      if (result.handle != null && result.handle !== next.foreground)
        return turn.stopFor('launch_focus','打开后窗口已切换，后续操作已暂停。')
      turn.visual.beforeActionImage=undefined
      turn.task.work.dispatched({name:'launch'})
      turn.task.work.observe('launch','changed')
      turn.task.work.recordEffect('launch','changed',undefined,turn.frame.foreground!==next.foreground)
      if(launch.remaining){turn.task.work.claim(launch.remaining);turn.task.work.setOpen([launch.remaining])}
      turn.frame = next
      turn.identifying=false
      turn.visual.reviewReference=null
      turn.task.launchWindow = result.handle
      results.push({name,ok:true,state:result.state,target:result.target})
      turn.job.remember({name:'launch',target:name})
      turn.task.launch(name === launch.targets.at(-1) ? launch.remaining : '',name)
      turn.inFlight=false
      turn.recovering=false
      turn.manager?.save(turn,'running')
      linkProgress(turn)
      turn.log('observed',{action:'launch',pending:turn.task.remaining(turn.goal).length})
      if (turn.pendingControl) return turn.applyControl()
      turn.corrections = 0
    }
    turn.output(call, {ok:true, results, remaining:launch.remaining,
      drawing:turn.task.strokeStats.describe(),pending:turn.task.remaining(turn.goal || turn.goalDraft).slice(0,10),
      instruction:'results 记录应用启动接口的返回状态。'})
  }
  if (turn.autoVad && turn.vadEnabled) {
    try { await turn.setTurnDetection(false) } catch { return turn.stopFor('vad','无法切换到操作模式，请重新开启对话') }
    if (turn.phase === 'closed') return
  }
  await turn.observe(turn.frame)
}
