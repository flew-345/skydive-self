import { EventEmitter } from 'node:events'
// Opt-in, billable. Uploads only synthesized PCM and a closed local fixture.
// Run via Electron with a comma-separated list of version:case pairs.
import { app, BrowserWindow, screen } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { visualSample } from '../src/agent/screen-effect.mjs'
import { WebSocket } from 'ws'
import { makeFrame, VisualObserver, encodeObservation } from '../src/main/vision.mjs'
import { observationHooks } from '../src/main/observation-tools.mjs'
const dir=path.resolve('tools/live-data')
const replay=process.argv.includes('--offline-replay')
const centered=process.argv.includes('--centered')
const model='qwen3.8-omni-flash-realtime'
const key=replay?'offline':process.env.QWEN_REALTIME_API_KEY
let workspaceId=''
delete process.env.QWEN_REALTIME_API_KEY
app.setPath('userData',fs.mkdtempSync(path.join(os.tmpdir(),'sky-api-')))
app.commandLine.appendSwitch('force-renderer-accessibility')
const clock=()=>performance.now()
async function test(win,version,id) {
  if(!['extended','dense','small','route','form','wizard'].includes(id))throw Error('Invalid case')
  if(!replay && !['v512','v513','v514','v515','dev'].includes(version))throw Error('Unsupported Flash benchmark version')
  const root=path.resolve(({v515:'release/0.5.15/win-unpacked/resources/app.asar',v514:'release/0.5.14/win-unpacked/resources/app.asar',v512:'release/0.5.12/win-unpacked/resources/app.asar',v513:'release/0.5.13/win-unpacked/resources/app.asar',v53:'release/0.5.3/win-unpacked/resources/app.asar',v51:'release/win-unpacked/resources/app.asar',rc:'release/0.5.3-rc.1/win-unpacked/resources/app.asar',v52:'release/0.5.2/win-unpacked/resources/app.asar',dev:'.'})[version])
  const load=f=>import(pathToFileURL(path.join(root,'src',f)).href)
  const {QwenTurn}=await load('provider-broker/qwen.mjs')
  const {UiaBridge}=await load('native/uia.mjs')
  const {encodeFrame,pointOnDisplay}=await load('main/desktop.mjs')
  const bridge=new UiaBridge({scriptPath:path.join(root+(version==='dev'?'':'.unpacked'),'src/native/uia-helper.ps1')})
  const wc=win.webContents
  const url=pathToFileURL(path.resolve('tools/bench-window.html')).href+'#'+id
  await win.loadURL('about:blank')
  await win.loadURL(url)
  win.showInactive()
  const foreground=win.getNativeWindowHandle().readBigUInt64LE()
  const js=source=>wc.executeJavaScript(source)
  const measure=()=>js('measure()')
  const bounds=win.getContentBounds()
  const scaleFactor=screen.getDisplayMatching(bounds).scaleFactor
  await bridge.request({cmd:'ping'},2500)
  const fast=process.argv.includes('--fast-voice')
  const wav=fs.readFileSync(path.join(dir,id+(fast?'-fast':'')+'.wav'))
  const lead=process.argv.includes('--preroll')?400:0
  const pcm=Buffer.concat([Buffer.alloc(lead*32),wav.subarray(wav.indexOf('data')+8)])
  let end=pcm.length-2
  while(end>0 && Math.abs(pcm.readInt16LE(end))<300)end-=2
  const log={version,id,model:replay?'offline':model,voice:Math.round(end/32),steps:[],clicks:0,hits:0,rawHits:0,blocks:0,errors:0,commits:0}
  if(fast)log.fast=true
  if(lead)log.preRollMs=lead
  const capture=async()=>{
    if(wc.getURL()!==url) throw Error('Test window left fixture')
    wc.invalidate()
    await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))')
    const image=(await wc.capturePage()).resize({width:1440})
    return {foreground,bounds,scaleFactor,image:encodeFrame(image),sample:visualSample(image),time:Date.now(),id:1}
  }
  const modern=version==='dev'||version==='v514'||version==='v515'
  // Constrain read tools to the isolated fixture. No system FromPoint, window enumeration or screenshots.
  const abort=new AbortController()
  const report=e=>{
    if(e.type==='frame_sent')(log.sent??=[]).push([e.frame_id,e.kind,e.ageMs])
    if(e.type==='frame_check')(log.checks??=[]).push(e.reason)
    if(e.type==='proposal' && fault)(log.proposals??=[]).push(e.raw)
    if(e.type==='observation')(log.observed??=[]).push([e.tool,e.previous,e.frame_id,e.zoom])
    if(e.type==='action')(log.effects??=[]).push({step:e.step,action:e.action,effect:e.effect,evidence:e.evidence,grounding:e.grounding,
      frame:e.frame_id,next:e.next_frame_id,executed:e.executed})
    if(e.type==='guard')(log.guards??=[]).push(e.code)
    if(e.type==='observation_stop')log.samples=e.samples
  }
  const observer=new VisualObserver({signal:abort.signal,trace:report,onSpeech:f=>turn.image(f),read:async()=>{
    if(wc.getURL()!==url)throw Error('Test window left fixture')
    const raw=await wc.capturePage()
    if(wc.getURL()!==url)throw Error('Test window left fixture')
    return makeFrame(raw,{foreground,bounds,scaleFactor,id:1,backend:'fixture'})
  }})
  const tools=observationHooks(observer,{
    snapshot:()=>bridge.snapshot(foreground,{fresh:true}), point:async()=>null,request:async()=>null
  },screen,report)
  const frame=modern ? encodeObservation(await observer.take()) : await capture()
  let injected=false
  const fault=process.argv.includes('--conflict')?'conflict':process.argv.includes('--move-target')?'move':null
  if(fault)log.fault=fault
  const point=a=>{const p=pointOnDisplay(bounds,a.x,a.y);return {x:p.x-bounds.x,y:p.y-bounds.y}}
  const hit=(m,p)=>m.targets.some(t=>t.correct&&p.x>=t.x&&p.y>=t.y&&p.x<t.x+t.w&&p.y<t.y+t.h)
  let intended,voiceEnd,lastWarm=0,resolve,finish=false
  const done=new Promise(r=>{resolve=r})
  const elapsed=()=>Math.round(clock()-voiceEnd)
  function stop(status){if(!finish){finish=true;log.status=status;if(!replay)log.ms=elapsed();resolve()}}
  class TraceSocket extends WebSocket {
    constructor(...args){
      super(...args)
      this.on('close',(code,why)=>{if(!finish && this===turn.socket){log.close=code;if(/quota/i.test(String(why)))log.provider='quota'}})
      this.on('error',e=>{log.socket=e.code??'error'})
      this.on('unexpected-response',(_,res)=>{log.http=res.statusCode})
      this.on('message',m=>{
        const e=JSON.parse(m)
        if(!log.commits && process.argv.includes('--diagnose') && /^[a-z_.]+$/.test(e.type)){
          const events=log.events??={}
          events[e.type]=(events[e.type]??0)+1
        }
        if(e.type==='response.done'){
          for(const c of e.response?.output??[]) {
            if(c.type!=='function_call')continue
            let a
            try{a=typeof c.arguments==='string'?JSON.parse(c.arguments):c.arguments}catch{}
            const shape=v=>Array.isArray(v)?'['+v.length+']':typeof v
            const action=a?.action
            const tag=['click','wait','type','move','scroll','key','ask','done'].includes(action)?action:'other'
            const record={t:elapsed(),a:tag}
            if(tag==='click'){
              record.xy=[shape(a.x),shape(a.y)]
              record.label=Boolean(a.target)
              if(Array.isArray(a.x)&&Array.isArray(a.y))record.pair=a.x[1]===a.y[0]&&a.y[0]===a.y[1]
            }
            ;(log.calls??=[]).push(record)
          }
        }
        if(e.type==='error'||!e.type) {
          const detail=String(e.error?.message??e.message??'')
          log.category=/turn queue overflow/i.test(detail)?'turn-queue':/image|frame/i.test(detail)?'image':/audio|speech/i.test(detail)?'audio':/context|token/i.test(detail)?'context':/rate|limit|quota/i.test(detail)?'limit':'unknown'
          log.errorKeys=Object.keys(e.error??e).filter(k=>/^[a-z_]+$/i.test(k))
          log.errorType=String(e.error?.type??'').replace(/[^A-Za-z_.]/g,'').slice(0,50)
        }
        const code=e.error?.code ?? e.code
        if(code!=null) log.provider=/^Arrearage$/i.test(code)?'Arrearage':'other'
      })
    }
    send(s,...args){
      const e=JSON.parse(s)
      if(e.type==='input_image_buffer.append')log.images=(log.images??0)+1
      if(e.item?.output) {
        const out=JSON.parse(e.item.output)
        if(!out.ok) {
          log.errors++
          const reason=out.reason??''
          ;(log.problems??=[]).push(/目标文字|控件|按钮/.test(reason)?'ground':/坐标|参数|格式/.test(reason)?'args':/目标|核对|变化/.test(reason)?'verify':'other')
        }
      }
      return super.send(s,...args)
    }
  }
  class Offline extends EventEmitter {
    send() {}
    terminate() {}
  }
  const turn=new QwenTurn(key,{
    capture, caption(){}, transcript(){},
    ...(modern?tools:{}),
    trace(e){
      report(e)
      if(e.type==='end'&&!finish)log.stopCode=e.code
      if(e.type==='plan_invalid'){log.invalidPlans=(log.invalidPlans||0)+1;(log.planIssues??=[]).push(e.reason)}
      if(e.type==='complete')log.result=e.status
      if(e.type==='session_rotation')log.rotations=(log.rotations||0)+1
      if(e.type==='plan')log.planSteps=e.steps
      if(e.type==='correction')(log.corrections??=[]).push(e.code)
    },
    prepare(){if(clock()-lastWarm>500){lastWarm=clock();bridge.prefetch(foreground).catch(()=>{})}},
    committed(){log.commits++;log.vad??=elapsed();if(modern)observer.set('thinking')},
    launch:async()=>({ok:false,reason:'当前页面无需启动程序'}),
    async ground(a,f,opts){
      const before=await measure()
      const rawHit=Number.isFinite(a?.x)&&Number.isFinite(a?.y)?hit(before,point(a)):null
      if(rawHit!==null){
        log.rawClicks=(log.rawClicks??0)+1
        log.rawHits=(log.rawHits??0)+Number(rawHit)
      }
      if(!injected && fault){
        injected=true
        if(fault==='move')log.rawAtMove=rawHit?'on-target':'off-target'
        // Keep the target bounds in the same way normal grounding supplies
        // evidence, but deliberately discard the corrected click point.
        const evidence=await bridge.groundClick(a,f,screen,opts)
        await js("document.querySelectorAll('button')[17].style.transform='translateY(45px)'")
        if(fault==='conflict')return {blocked:true,code:'LABEL_CONFLICT',reason:'附近控件与目标文字不符，请核对目标和坐标。'}
        await sleep(120)
        return {...(process.argv.includes('--no-candidate')?{}:evidence),action:a,via:'coordinates'}
      }
      if(a.x===undefined)log.labelOnly=(log.labelOnly??0)+1
      const start=clock()
      const r=await bridge.groundClick(a,f,screen,opts)
      ;(log.groundMs??=[]).push(Math.round(clock()-start))
      if(process.argv.includes('--diagnose')) {
        const m=await measure()
        const p=point(r?.action??a)
        const inside=m.targets.findIndex(t=>p.x>=t.x&&p.y>=t.y&&p.x<t.x+t.w&&p.y<t.y+t.h)
        const label=await js("Array.from(document.querySelectorAll('button,input')).findIndex(n=>(n.getAttribute('aria-label')||n.textContent)==="+JSON.stringify(a.target)+")")
        const now=win.getContentBounds()
        ;(log.diagnostics??=[]).push({via:r?.via,raw:point(a),p,inside,label,expected:m.targets.findIndex(t=>t.correct),moved:now.x!==bounds.x||now.y!==bounds.y})
      }
      if(r?.blocked)log.blocks++
      return r
    },
    async act(a,f){
      if(log.steps.length>=20 || finish)throw Error('Step limit')
      if(!replay)log.first??=elapsed()
      const m=await measure()
      if(finish)return
      if(a.name==='click'){
        const p=point(a)
        const target=replay?{targets:[{...intended,w:intended.width,h:intended.height,correct:true}]}:m
        const correct=hit(target,p)
        if(!replay)await sleep(230)
        if(modern)await observer.guard(f,a,true)
        if(finish)return
        log.steps.push(correct?'hit':'miss')
        log.clicks++
        log.hits+=Number(correct)
        for(const type of ['mouseDown','mouseUp'])wc.sendInputEvent({type,...p,button:'left',clickCount:1})
      }else{
        log.steps.push(a.name)
        if(a.name==='type')await wc.insertText(a.text)
        else if(a.name==='wait')return sleep(a.ms)
        else if(a.name==='key' && ['TAB','ENTER','BACKSPACE','CTRL+A'].includes(a.key)){
          const keyCode=({TAB:'Tab',ENTER:'Enter',BACKSPACE:'Backspace','CTRL+A':'A'})[a.key]
          for(const type of ['keyDown','keyUp']) wc.sendInputEvent({type,keyCode,modifiers:a.key==='CTRL+A'?['control']:[]})
        }
      }
      if(!modern)await sleep(replay?45:420)
      if(!finish && !replay && (await measure()).ok)log.reached??=elapsed()
    },
    complete:s=>stop(log.result?(log.result==='done'?'reply':log.result):/无法|未确认|暂停|不能|没能|未能|没有|请问|[?？]/.test(s)?'uncertain':'reply'),
    stop:s=>{
      if(log.stopCode==='VAD_NO_SPEECH')return stop('no-speech')
      if(log.provider==='Arrearage'||log.provider==='quota'||/欠费|频繁|额度|配额/.test(s))return stop('quota')
      stop(['API_HANDSHAKE','CONNECTION_ERROR','DISCONNECTED'].includes(log.stopCode)?'network':'stop')
    }
  },replay?Offline:TraceSocket,{manual:replay,model,workspaceId})
  const timeout=setTimeout(()=>turn.end('timeout'),85000)
  try{
    if(replay){
      await runReplay(turn,id,js,bounds,log,rect=>{intended=rect})
      const {ok,progress,fields,typed}=await measure()
      console.log(JSON.stringify({...log,mode:centered?'centered':'offline',ok,progress,fields,typed}))
      return 'replay'
    }
    while(!finish && turn.phase!=='listening')await sleep(25)
    const start=clock()
    voiceEnd=start+end/32
    if(modern)observer.start()
    for(let n=0;n<pcm.length/3200+48 && !finish && turn.phase==='listening';n++){
      await sleep(Math.max(0,start+n*100-clock()))
      if(turn.phase!=='listening')break
      if(!modern && n%10===0)turn.image({...frame,time:Date.now()})
      const chunk=Buffer.alloc(3200)
      if(n*3200<pcm.length)pcm.copy(chunk,0,n*3200,(n+1)*3200)
      turn.audio(chunk)
      if(n===Math.ceil(end/3200)+15 && turn.phase==='listening')turn.finish()
    }
    await done
    abort.abort()
    const {ok,progress,fields,typed}=await measure()
    console.log(JSON.stringify({...log,ok:log.commits?ok:null,progress,fields,typed}))
    return log.status==='network'&&!log.commits?'connect':log.status
  } finally {clearTimeout(timeout);abort.abort();turn.end();bridge.close()}
}
async function main(){
  await app.whenReady()
  if(!replay){
    workspaceId=(process.env.SKYDIVE_QWEN_WORKSPACE_ID || '').trim()
    if(!/^[A-Za-z0-9][A-Za-z0-9-]{2,64}$/.test(workspaceId))throw Error('Workspace required for Flash')
    if(!key)throw Error('Missing QWEN_REALTIME_API_KEY')
  }
  app.setAccessibilitySupportEnabled(true)
  const win=new BrowserWindow({width:1120,height:720,show:false,frame:false,resizable:false,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}})
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('will-navigate',e=>e.preventDefault())
  const pairs=process.argv[2].split(',')
  for(const [i,pair] of pairs.entries()){
    let status=await test(win,...pair.split(':'))
    if(status==='connect'){
      await sleep(2000)
      status=await test(win,...pair.split(':'))
    }
    if(status==='connect'||status==='quota')break
    if(!replay && i<pairs.length-1)await sleep(/:(small|dense)$/.test(pair)?5000:35000)
    else await sleep(250)
  }
}
main().then(()=>app.exit(0),e=>{console.error(e.name,e.code,e.stack?.split('\n')[1]);app.exit(1)})

// Deterministic controller for the exact same fixture and packaged QwenTurn. No connection.
async function runReplay(turn,id,js,bounds,log,setTarget){
  const scripts={
    extended:'北京 上海 杭州 南京 成都 武汉 长沙 广州 天津 深圳 西安 宁波 青岛 厦门 三亚 苏州'.split(' '),dense:['蓝莓'],small:['月亮'],route:'北京 上海 杭州 南京 成都 武汉 长沙 广州'.split(' '),
    form:['标题',{action:'type',text:'春游'},'人数',{action:'type',text:'8'},'周六','上午','公园','预览'],
    wizard:'杭州 高铁 下一步 周日 下午 下一步 双人 靠窗 预览'.split(' ')
  }
  const event=(type,data={})=>turn.receive(JSON.stringify({type,...data}))
  const output=(i,a)=>event('response.done',{response:{status:'completed',output:[
    {type:'function_call',call_id:'a'+i,name:'desktop_action',arguments:JSON.stringify(a)}]}})
  turn.audio(Buffer.alloc(3200))
  turn.finish()
  await event('session.created')
  await event('session.updated')
  if (id==='route') await event('conversation.item.input_audio_transcription.completed',
    {transcript:'请在这个页面依次点击北京、上海、杭州、南京、成都、武汉、长沙、广州，全部点完就停。'})
  log.localMs=[]
  const actions=[...scripts[id],{action:'done',text:'完成'}]
  let index=0, attempts=0, offTarget=process.argv.includes('--off-target-raw')
  while(index<actions.length && attempts<64){
    if(turn.phase==='committing')await event('input_audio_buffer.committed')
    if(turn.phase!=='reply')break
    const arg=actions[index]
    let a=arg
    if(typeof arg==='string'){
      const rect=await js("Array.from(document.querySelectorAll('button,input')).find(n=>(n.getAttribute('aria-label')||n.textContent)==="+JSON.stringify(arg)+")?.getBoundingClientRect().toJSON()")
      if(!rect)break
      setTarget(rect)
      const offset=!centered && index%3!==2
      const labelled=index%3!==1
      a={action:'click',x:Math.round((rect.x+rect.width/2)*1000/(bounds.width-1)),
        y:Math.round((offset?rect.bottom+6:rect.y+rect.height/2)*1000/(bounds.height-1)),target:labelled?arg:undefined}
      if(offTarget){
        offTarget=false
        a.x=500
        a.y=900
      }
    }
    const t=clock()
    await output(++attempts,a)
    if(a.action==='click')log.localMs.push(Math.round(clock()-t))
    // A rejected action was not executed; retry the same scripted goal after
    // the correction frame is committed, recomputing its current geometry.
    if(turn.task.rejected)continue
    // A doubtful completion asks for another fresh capture. Resend done once
    // per warning so the offline oracle also exercises the final refusal path.
    if(a.action==='done' && turn.phase==='committing' && turn.task.warned)continue
    index++
  }
}
