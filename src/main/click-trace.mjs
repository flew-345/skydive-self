// One instance per connection. These stages are diagnostics only.
export function clickTrace({owner, feed, timeline, log, recordClick}) {
  let clickId=0,stage='',started=0
  const vision=(event,data)=>owner().log(event,{...data,clickId,stage,elapsed:Math.round(performance.now()-started)})
  return {
    event:vision,
    begin() {
      started=performance.now()
      stage='initial'
      return ++clickId
    },
    prepared() { stage='prepare' },
    log:(event,data)=>{
      if(event==='media_commit'&&feed.owner===owner())
        data={...data,...feed.memory.stats(),...feed.stats()}
      const related=stage && (data.action==='click'||['feedback_frame','cv_local','visual_advice','authority_block','visual_refresh','correction','ocr','speech_block','action_failed','end'].includes(event))
      if(related && !data.clickId)data={...data,clickId,stage,elapsed:Math.round(performance.now()-started)}
      log(event,data)
      if(event==='dispatch' && data.action==='click')stage='observe'
      if(['observed','authority_block','visual_refresh','result','end'].includes(event))stage=''
      if(event==='correction' && stage)stage='recovery'
    },
    input(frame, via, data) {
      vision(data.status==='sent'?'dispatch':'click_aborted',{action:'click',reason:data.status,kind:via,
        frameId:frame.frameId,latestId:feed.latest?.frameId,frameAge:Date.now()-frame.time,
        modelX:data.model[0],modelY:data.model[1],plannedX:data.planned.x,plannedY:data.planned.y,
        finalX:data.final.x,finalY:data.final.y,actualX:data.actual?.x,actualY:data.actual?.y,scale:data.scale,
        moved:data.final.x!==data.planned.x||data.final.y!==data.planned.y})
      if(owner()===feed.owner&&data.status==='sent')try{
        timeline?.afterClick(feed.memory,frame,feed.latest,data,clickId)
      }catch{ /* Optional post-dispatch telemetry. */ }
      try { recordClick(data) } catch { /* Diagnostics must not affect input. */ }
    }
  }
}
