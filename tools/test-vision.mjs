// Windows-only dynamic fixture. No microphone, cloud requests or OS input.
// Capture only our renderer. Read-only UIA checks never print real window titles.
import { app, BrowserWindow, screen } from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { VisualObserver, makeFrame, encodeObservation, mapZoom, regionDiff, screenEvidence } from '../src/main/vision.mjs'
import { observationHooks } from '../src/main/observation-tools.mjs'
import { UiaBridge } from '../src/native/uia.mjs'

app.setPath('userData',fs.mkdtempSync(path.join(os.tmpdir(),'sky-vision-')))
app.commandLine.appendSwitch('force-renderer-accessibility')
const html=`<style>
body{margin:0}button,div,input,video{position:absolute}
button{z-index:2;left:20px;top:20px;width:130px;height:54px;background:#36e;color:white;border:none}
#menu{top:80px;left:20px;width:130px;height:50px;background:#6e3;display:none}
button:hover+#menu{display:block}
#slow{left:200px;top:20px;background:#f33;width:240px;height:120px}
video{left:20px;top:160px;width:420px;height:180px;background:#111}
#bar{left:20px;top:285px;width:420px;height:55px;background:#ff0}
input{top:360px;left:20px;width:420px;margin:0}
</style><button id="test" hidden>Fixture</button><div id="menu"></div>
<div id="slow"></div><video muted></video><div id="bar"></div><input type="range" value="10">
<script>
const v=document.querySelector('video'), range=document.querySelector('input')
const c=document.createElement('canvas'), ctx=c.getContext('2d')
c.width=400;c.height=170
let tick=0
v.srcObject=c.captureStream(12)
setInterval(()=>{tick++;ctx.fillStyle='hsl('+(tick*23%360)+',65%,55%)';ctx.fillRect(0,0,400,170)},40)
</script>`
const data=s=>'data:text/html;charset=utf-8,'+encodeURIComponent(s)
const hwnd=w=>w.getNativeWindowHandle().readBigUInt64LE()
async function main(){
  await app.whenReady()
  app.setAccessibilitySupportEnabled(true)
  const bridge=new UiaBridge({scriptPath:path.resolve('src/native/uia-helper.ps1'),timeoutMs:1500})
  const options={show:false,frame:false,alwaysOnTop:true,webPreferences:{sandbox:true,backgroundThrottling:false}}
  const win=new BrowserWindow({...options,x:30,y:40,width:500,height:420})
  const wc=win.webContents, js=s=>wc.executeJavaScript(s)
  const events=[], trace=e=>events.push(e)
  const abort=new AbortController()
  const bounds=win.getContentBounds(), scaleFactor=screen.getDisplayMatching(bounds).scaleFactor
  const observer=new VisualObserver({signal:abort.signal,trace,read:async()=>makeFrame(await wc.capturePage(),
    {bounds,scaleFactor,foreground:hwnd(win),id:1,backend:'fixture'})})
  const hooks=observationHooks(observer,bridge,screen,trace)
  const pt=(x,y)=>({x:Math.round(x*1000/(bounds.width-1)),y:Math.round(y*1000/(bounds.height-1))})
  const normRect=(x,y,w,h)=>{const a=pt(x,y),b=pt(x+w,y+h);return{x:a.x,y:a.y,width:b.x-a.x,height:b.y-a.y}}
  const mouse=(type,x,y,extra={})=>wc.sendInputEvent({type,x,y,...extra})
  const render=()=>js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))')
  try{
    await win.loadURL(data(html))
    win.showInactive()
    await bridge.request({cmd:'ping'},3500)
    await render()
    observer.start()
    observer.set('thinking')
    const initial=await hooks.capture()
    await js('setTimeout(()=>test.hidden=false,230);true')
    const p=pt(84,46)
    const appeared=await hooks.inspect('wait_for_change',{...p,ms:1500},initial)
    assert.equal(appeared.info.changed,true)
    assert.equal(await js('test.hidden'),false)
    const point=await hooks.inspect('inspect_point',p,appeared.frame)
    assert.equal(point.info.point?.type,'Button')
    assert.equal(point.info.point.label,'Fixture')
    const z=await hooks.inspect('zoom_region',{...p,width:310,height:200},point.frame)
    assert.equal(z.frame.zoom.frame_id,z.frame.frame_id)
    const mapped=mapZoom({space:'zoom',x:500,y:500},z.frame.zoom.region)
    assert.ok(Math.abs(p.x-mapped.x)<5 && Math.abs(p.y-mapped.y)<8)
    console.log('OK delayed button, Windows FromPoint and raw zoom')
    mouse('mouseMove',80,45)
    const menu=await hooks.inspect('wait_for_change',{...pt(85,102),ms:1200},point.frame)
    assert.equal(menu.info.changed,true)
    assert.equal(await js('menu.offsetHeight'),50)
    console.log('OK hover menu')
    await js('v.play().then(()=>true)')
    await delay(300)
    assert.ok(await js('!v.paused && v.currentTime>0'))
    const moving=await hooks.capture()
    await delay(150)
    const movingNext=await observer.take(true)
    assert.ok(regionDiff(moving,movingNext,normRect(20,160,400,170))>.08,'fixture video must actually animate')
    const quietTarget=pt(84,46), buttonRegion=normRect(20,20,130,54)
    const movingEvidence=screenEvidence(moving,movingNext,{name:'click',...quietTarget},{candidates:[buttonRegion]})
    assert.equal(movingEvidence.effect,'changed')
    assert.equal(movingEvidence.scope,'scene')
    await observer.guard(moving,{name:'click',...quietTarget},{candidates:[buttonRegion]})
    console.log('OK playing video animation is weak evidence and does not veto a stable target')
    await js('v.pause();true')
    assert.equal(await js('v.paused'),true)
    const video=await hooks.capture()
    await js('setTimeout(()=>bar.hidden=true,160);true')
    await delay(410)
    await assert.rejects(observer.guard(video,pt(160,308),true),{reason:'target'})
    console.log('OK video play, pause, vanished controls blocked')
    observer.set('drag')
    const start=await hooks.capture()
    mouse('mouseDown',68,369,{button:'left',clickCount:1})
    for(let x=70;x<390;x+=16){mouse('mouseMove',x,369,{modifiers:['leftButtonDown']});await delay(16)}
    mouse('mouseUp',389,369,{button:'left',clickCount:1})
    await observer.settle(start,pt(68,369))
    assert.ok(await js('Number(range.value)>75'))
    assert.ok(observer.counts.drag>=2)
    console.log('OK progress slider drag')
    const loading=await hooks.capture()
    await js('setTimeout(()=>slow.style.background="#272",720);true')
    const changed=await hooks.inspect('wait_for_change',{...pt(300,80),ms:1800},loading)
    assert.equal(changed.info.changed,true)
    assert.ok(await js('slow.style.background!==""'))
    const thinking=await hooks.inspect('observe_screen',{},changed.frame)
    await js('test.style.left="230px";true')
    await delay(380)
    assert.ok(observer.latest.frame_id>thinking.frame.frame_id)
    await assert.rejects(observer.guard(thinking.frame,p),{code:'STALE_FRAME',reason:'target'})
    const q=pt(290,46)
    await js('test.hidden=true;true')
    await render()
    const missing=encodeObservation(await observer.take(true))
    await js('setTimeout(()=>test.hidden=false,120);true')
    const retry=await hooks.inspect('retry',q,missing)
    assert.ok(retry.frame.frame_id>missing.frame_id && retry.frame.zoom && retry.frame.image!==missing.image)
    assert.ok(retry.info.uia.available)
    assert.equal(retry.info.point?.label,'Fixture')
    console.log('OK slow page, target moved during thinking, target appearing on retry')
    const popup=new BrowserWindow({...options,parent:win,x:555,y:80,width:260,height:120})
    await popup.loadURL(data('<title>FixturePopup</title><button>PopupTest</button>'))
    popup.showInactive()
    await delay(400)
    const surfaces=await bridge.request({cmd:'surfaces'},2000)
    const ours=surfaces?.surfaces?.filter(n=>[hwnd(win),hwnd(popup)].some(id=>String(id)===n.handle))
    assert.ok(ours?.length===2,'Both test windows should be listed')
    const tray=surfaces.surfaces.some(n=>/Shell_TrayWnd|NotifyIconOverflowWindow/.test(n.className))
    const desktop={check:()=>observer.check(),take:async()=>({...await observer.take(true),bounds:screen.getPrimaryDisplay().bounds})}
    const list=observationHooks(desktop,{
      request:async()=>({surfaces:ours.map(n=>({...n,pid:-1}))}),
      snapshot:(...a)=>bridge.snapshot(...a)
    },screen,trace)
    const windows=await list.inspect('list_windows',{},retry.frame)
    const index=ours.findIndex(n=>n.handle===String(hwnd(popup)))
    assert.equal(windows.info.windows.length,2)
    const detail=await list.inspect('inspect_window',{index},windows.frame)
    assert.ok(detail.info.controls.some(n=>n.label==='PopupTest'))
    await assert.rejects(observer.guard({...retry.frame,foreground:hwnd(popup)},p,true),{reason:'window'})
    popup.destroy()
    console.log('OK independent popup, secondary window and foreground switch. Actual Windows tray visible:',tray)
    assert.ok(events.some(e=>e.type==='observation' && e.tool==='retry' && e.zoom && e.fresh && e.refreshedUIA))
  }finally{abort.abort();bridge.close();win.destroy()}
}
main().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)})
