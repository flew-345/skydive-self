import {describeStop} from './diagnostics.mjs'
import {describeClick} from './click-trace.mjs'
import fs from 'node:fs'
import path from 'node:path'

// Allow only internal event names, numbers, booleans and enumerated codes.
// Never serialize provider responses, exception text, labels, paths or goals.
export function eventLog(dir,run=Date.now()) {
  const file=path.join(dir,'task-events.jsonl')
  let seq=0,trace=[],recent=[]
  return (event,fields={})=>{
    try {
      const row={time:new Date().toISOString(),run,seq:++seq,event}
      for(const key of ['speechId','pendingVoice','retryable','errorGroup','version','job','turn','step','revision','epoch','goalChars','contextChars','expectedStage','reportedStage','observation','commits','reviews','count','ms','hasGoal','sameWindow','uncertain','pending','hasText','auto','margin','related','audioMs','rms','unknown',
        'holding','wasReady','closeCode','stalled','idle','inReview','frameAge','frameId','captureMs','prepareMs','sendMs','committed','videoTokens','audioTokens','inputTokens','outputTokens','decisionMs','overlayError','latestId','liveScale','panelX','panelY','panelW','panelH','panelHit','checkedX','checkedY','packetsRequested','packetsSent','clickId','elapsed','base','rank','support','shape','glyph','labelSupport','penalty','runner',
        'pointX','pointY','originX','originY','width','height','sourceX','sourceY','modelX','modelY','plannedX','plannedY','finalX','finalY','actualX','actualY','cursorDX','cursorDY','scale','offset','moved',
        'startX','startY','cursorReread','echoX','echoY','expectedX','expectedY','recheckX','recheckY','cursorCaughtUp',
        'tile1','tile2','tile3','tile4','moveStep','echoDelayMs','recheckDelayMs',
        'contours','geometry','clipped','small','large','aspect','fill','distance','duplicate','contrast','centered','outside','boxes','eligible','nodes','inside','score',
        'historyCount','historyBytes','historySpan','anchorId','anchorOffset','previewMs','tailMs','spokenMs','firstImageMs','lastImageMs','historyAge','historyOffset','sameCrop','sameScreen',
        'sourceMs','sampleMs','resizeMs','encodeMs','intervalMs','visualAgeMs','fenceMs','feedbackReads',
        'jpegQuality','jpegBytes','encodeAttempts','reduced','cachedTokens',
        'feedFrames','feedSpanMs','feedFps','meanSourceMs','maxSourceMs','feedFailures','focusChanges',
        'analysisFrames','analysisSkipped','analysisPeakMs','analysisErrors','transientCount','noticeCount','singleCount','listedCount','evictedCount',
        'previousId','different','ambiguous','share','shadowQueries','offsetX','offsetY','spanMs','cropMs','motionY','motionSteps','disagreement','hotFrames','hotBytes','nativeFrames','electronFrames','idlePolls','lateReads','rssPeakMiB',
        'captureHr','nativeCapture','presentLagMs','scaleWorkerMs',
        'beforeId','afterId','shapeScore','refined','retry','preAgeMs','evidenceBytes','sampled','referenceAge','audioBytes','images','requestId','matched','httpStatus','discussion','hasImage','full','hasBefore','duration','draftLength','finalLength','updates','stable','changed','probeId'])
        if(Number.isFinite(fields[key]) || typeof fields[key]==='boolean') row[key]=fields[key]
      if(/^(?:[a-z_]{1,40}|[45]\d\d)$/.test(fields.providerCode??''))row.providerCode=fields.providerCode
      for(const key of ['request','audioSource','cause','inputPhase','delivery','phase','status','action','effect','reason','intent','label','kind','strategy','detail','stage'])
        if(typeof fields[key]==='string' && (/^[a-z_]{1,32}$/.test(fields[key]) || (key==='kind' && ['track-visual','unique-label','inside-editor'].includes(fields[key])))) row[key]=fields[key]
      if(fs.statSync(file,{throwIfNoEntry:false})?.size>1024*1024)
        fs.renameSync(file,file+'.1')
      fs.appendFileSync(file,JSON.stringify(row)+'\n')
      if(event==='utterance'||event==='new_speech')recent=[]
      recent.push(row)
      if(recent.length>120)recent.shift()
      const stopped=event==='end' && !row.wasReady && !['revision','status','quit','resume_button','interrupted'].includes(row.cause)
      if(stopped||event==='waiting_answer'){
        const related=recent.filter(r=>(r.turn==null||r.turn===row.turn)&&(!r.job||!row.job||r.job===row.job))
        const name=stopped?'last-stop.txt':'last-question.txt'
        try{fs.writeFileSync(path.join(dir,name),describeStop(related))}catch{}
      }
      if(event==='vision_start')trace=[]
      if(row.clickId && (!trace.length || (trace[0].turn===row.turn && trace[0].clickId===row.clickId))){
        if(trace.length || event==='vision_start')trace.push(row)
        if(trace.length && ['dispatch','click_aborted','input_result','observed','visual_advice','authority_block','visual_refresh','action_failed','speech_block','correction','ocr','end'].includes(event))
          fs.writeFileSync(path.join(dir,'last-click-trace.txt'),describeClick(trace))
      }
    } catch { /* Diagnostics must not interrupt an operation. */ }
  }
}
