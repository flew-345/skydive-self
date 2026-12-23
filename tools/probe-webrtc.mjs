// Opt-in, small WebRTC probe. Uses one synthetic WAV and a generated canvas;
// never uploads the real desktop. Run with Electron and explicit environment
// credentials; only numeric/status/event summaries are printed.
import { app, BrowserWindow } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const key=process.env.QWEN_REALTIME_API_KEY
const workspace=process.env.SKYDIVE_QWEN_WORKSPACE_ID
const model=process.env.SKY_PROBE_MODEL||'qwen3.8-omni-flash-realtime'
const wavPath=process.env.SKY_PROBE_WAV||path.resolve('tools/live-data/small.wav')
const width=Number(process.env.SKY_PROBE_WIDTH||1280), height=Number(process.env.SKY_PROBE_HEIGHT||720), fps=Number(process.env.SKY_PROBE_FPS||2)
const mode=process.env.SKY_PROBE_MODE||'voice'
const seconds=Number(process.env.SKY_PROBE_SECONDS||25)
const continuePath=process.env.SKY_PROBE_CONTINUE_WAV||''
app.setPath('userData',fs.mkdtempSync(path.join(os.tmpdir(),'sky-rtc-')))
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('autoplay-policy','no-user-gesture-required')
const summarize=event=>{
  if(event.kind==='text-delta')return {type:'text.delta',length:(event.delta||'').length}
  if(event.kind==='server'&&event.event.type==='input_audio_buffer.speech_started')return {type:event.event.type}
  return event
}
async function main(){
  if(!key||!/^[A-Za-z0-9][A-Za-z0-9-]{2,64}$/.test(workspace||''))throw Error('Missing local workspace/key for probe')
  await app.whenReady()
  const win=new BrowserWindow({show:false,width:900,height:600,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required'}})
  const wc=win.webContents
  await win.loadFile(path.resolve('tools/webrtc-probe.html'))
  const js=source=>wc.executeJavaScript(source,true)
  const all=[]
  win.webContents.on('console-message',(_,level,message)=>{if(level===2)console.error('renderer',String(message).slice(0,160))})
  try{
    const audioBase64=fs.readFileSync(wavPath).toString('base64')
    const started=Date.now()
    const continueBase64=continuePath?fs.readFileSync(continuePath).toString('base64'):''
    const offer=await js(`probe.start(${JSON.stringify({audioBase64,continueBase64,width,height,fps,tool:process.argv.includes('--tool')})})`)
    const endpoint=`https://${workspace}.cn-beijing.maas.aliyuncs.com/api/v1/webrtc/realtime?model=${encodeURIComponent(model)}`
    const response=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/sdp'},body:offer})
    const answer=await response.text()
    console.log(JSON.stringify({stage:'sdp',status:response.status,type:response.headers.get('content-type'),offerBytes:offer.length,answerBytes:answer.length,ms:Date.now()-started}))
    if(!response.ok)throw Error('SDP exchange failed HTTP '+response.status)
    await js(`probe.applyAnswer(${JSON.stringify(answer)})`)
    let seen=false
    for(let n=0;n<80&&!seen;n++){await delay(100);seen=await js('Boolean(probe.sessionSeen)')}
    if(!seen){
      const pending=await js('probe.takeEvents()')
      console.log(JSON.stringify({stage:'no-session-created',events:pending.filter(e=>e.kind!=='ice-candidate')}))
      throw Error('No session.created')
    }
    await js(`probe.configure({tool:${process.argv.includes('--tool')}})`)
    let updated=false
    for(let n=0;n<60&&!updated;n++){await delay(100);updated=await js('Boolean(probe.updated)')}
    if(!updated)throw Error('No session.updated')
    await js('probe.releaseMedia()')
    await delay(200)
    if(mode!=='silent')await js('probe.say()')
    else await js('probe.sendText("屏幕上按钮的文字是什么？")')
    const deadline=Date.now()+seconds*1000
    let sawDone=false
    const toolDelay=Number(process.env.SKY_PROBE_TOOL_DELAY||1200)
    let pendingTool=null, answerAt=0, answeredTool=false
    while(Date.now()<deadline&&(!sawDone||!answeredTool&&pendingTool)){
      const fresh=await js('probe.takeEvents()')
      for(const e of fresh){
        if(e.kind==='ice-candidate'){all.push(e);continue}
        if(e.kind==='text-delta'){all.push(e);process.stdout.write(e.delta);continue}
        if(e.kind==='server'&&e.event.type==='response.function_call_arguments.done'){
          pendingTool={id:e.event.call_id,name:e.event.name,args:JSON.parse(e.event.arguments||'{}')}
          console.log('\n'+JSON.stringify({kind:'tool-call',name:pendingTool.name,args:pendingTool.args,t:e.t}))
        }
        if(e.kind==='server'&&e.event.type==='response.done'){
          if(pendingTool&&!answeredTool){answerAt=Date.now()+toolDelay;console.log(JSON.stringify({kind:'tool-delay-start',ms:toolDelay,at:Date.now()}))}
          else{console.log('\n'+JSON.stringify(e));sawDone=true}
        }
        all.push(e)
        console.log('\n'+JSON.stringify(e))
      }
      if(pendingTool&&!answeredTool&&answerAt&&Date.now()>=answerAt){
        if(process.env.SKY_PROBE_COMMIT){
          await js(`probe.returnTool(${JSON.stringify(pendingTool.id)},${JSON.stringify({ok:true,target:pendingTool.args.target})})`)
          await js(`probe.send({type:"input_audio_buffer.commit"})`)
          await delay(250)
          await js(`probe.send({type:"response.create"})`)
          console.log(JSON.stringify({kind:'tool-returned-with-commit',at:Date.now()}))
        }else if(process.env.SKY_PROBE_TEXT_CONTINUE){
          await js(`probe.returnTool(${JSON.stringify(pendingTool.id)},${JSON.stringify({ok:true,target:pendingTool.args.target})})`)
          await js(`probe.injectTextAndContinue("工具已执行。请核对最新屏幕，继续完成用户要求并简短报告。")`)
          console.log(JSON.stringify({kind:'tool-returned-with-text',at:Date.now()}))
        }else if(continuePath){
          await js(`probe.returnTool(${JSON.stringify(pendingTool.id)},${JSON.stringify({ok:true,target:pendingTool.args.target})})`)
          console.log(JSON.stringify({kind:'tool-returned-without-create',at:Date.now()}))
          await js('probe.continueSpeech()')
          console.log(JSON.stringify({kind:'continue-speech-started',at:Date.now()}))
        }else{
          await js(`probe.answerTool(${JSON.stringify(pendingTool.id)},${JSON.stringify({ok:true,target:pendingTool.args.target})})`)
          console.log(JSON.stringify({kind:'tool-returned',at:Date.now()}))
        }
        answeredTool=true
      }
      await delay(100)
    }
    process.stdout.write('\n')
    const settings=await js('probe.settings')
    const frames=await js('probe.takeFrames()')
    console.log(JSON.stringify({stage:'end',sawDone,settings,frames:frames.length,lastFrames:frames.slice(-5),...(process.env.SKY_PROBE_ALL_FRAMES?{allFrames:frames}:{}),kinds:all.reduce((m,e)=>{const k=e.kind==='server'?e.event.type:e.kind;m[k]=(m[k]||0)+1;return m},{})}))
  }finally{try{await js('probe.close()')}catch{};win.destroy()}
}
main().then(()=>app.exit(0),e=>{console.error(e.name,e.code??'',String(e.message||'').slice(0,180));app.exit(1)})
