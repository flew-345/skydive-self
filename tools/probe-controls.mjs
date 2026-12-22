// Run on Windows with Electron. UIA reads only this test window.
// All pointer events are sent to its webContents, never to the system desktop.
import { app, BrowserWindow, screen } from 'electron'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { mkdtempSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import assert from 'node:assert/strict'
import { QwenTurn } from '../src/provider-broker/qwen.mjs'
import { visualSample } from '../src/agent/screen-effect.mjs'
import { perform, encodeFrame } from '../src/main/desktop.mjs'
import { UiaBridge } from '../src/native/uia.mjs'

app.setPath('userData',mkdtempSync(path.join(os.tmpdir(),'sky-controls-')))
app.commandLine.appendSwitch('force-renderer-accessibility')
class Socket extends EventEmitter {
  send(raw) {
    const e = JSON.parse(raw)
    if (e.item?.output) this.result = JSON.parse(e.item.output)
  }
  terminate() {}
}

const bridge = new UiaBridge({scriptPath:path.resolve('src/native/uia-helper.ps1')})
async function run() {
  await app.whenReady()
  app.setAccessibilitySupportEnabled(true)
  const win = new BrowserWindow({width:440,height:240,frame:false,show:false,resizable:false,
    webPreferences:{backgroundThrottling:false,sandbox:true,contextIsolation:true,nodeIntegration:false}})
  const wc = win.webContents
  const js = script=>wc.executeJavaScript(script)
  await win.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(
    '<title>Probe</title><meta charset="utf-8"><style>button{appearance:none;outline:none;background:#ddd;color:black;border:0;position:absolute;left:120px;top:90px;width:80px;height:40px}i{display:block;width:8px;height:8px;background:black}</style>'+
    '<i></i><button onclick="document.title=\'hit\'">保存</button>'))
  win.show(); win.focus(); wc.focus(); await js("document.querySelector('button').focus()")
  const foreground=win.getNativeWindowHandle().readBigUInt64LE()
  const {id,bounds,scaleFactor}=screen.getPrimaryDisplay()
  const origin=win.getContentBounds()
  const capture=async()=>{
    wc.invalidate()
    await js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
    const image=await wc.capturePage()
    return {id,bounds,scaleFactor,foreground,time:Date.now(),image:encodeFrame(image),sample:visualSample(image)}
  }
  const norm=(v,size)=>Math.round(v*1000/(size-1))
  assert.ok((await bridge.request({cmd:'ping'},3000))?.pong)
  let snapshot
  for(let i=0;i<6;i++) {
    snapshot=await bridge.snapshot(foreground,{fresh:true})
    if(snapshot?.nodes?.some(n=>n.type==='Document')) break
    await delay(200)
  }
  const live=bridge.snapshot.bind(bridge)
  const depthLimit=(hwnd,maxDepth)=>bridge.request({cmd:'snapshot',hwnd:String(hwnd),maxDepth,budgetMs:220})
  const describe=s=>({visited:s?.visited,truncated:s?.truncated,ms:s?.elapsedMs,
    button:s?.nodes?.some(n=>n.name==='保存' && n.type==='Button')})
  console.log({bounds,scaleFactor,origin,default:describe(snapshot)})
  for(const depth of [8,9,14]) console.log('depth',depth,describe(await depthLimit(foreground,depth)))
  for(const mode of ['depth8','default']) {
    // Only this instance in the probe uses a shallower UIA request. No production changes.
    bridge.snapshot=mode==='depth8' ? hwnd=>depthLimit(hwnd,8) : live
    for(const [target,animation,label] of [[undefined,false,'详情'],['保存',false,'保存'],['另存为',false,'保存'],[undefined,true,'保存']]) {
      await js("document.querySelector('button').textContent="+JSON.stringify(label))
      await js("document.title='miss'; document.querySelector('i').style.background='black';document.activeElement.blur()")
      await delay(120)
      let point,grounds=0
      const input={
        move(p){point={x:p.x-origin.x,y:p.y-origin.y}},
        click(){
          assert(point.x>=0 && point.y>=0 && point.x<origin.width && point.y<origin.height)
          for(const type of ['mouseDown','mouseUp']) wc.sendInputEvent({type,...point,button:'left',clickCount:1})
        }
      }
      const driver={foreground:()=>foreground,forWindow:()=>input}
      const panel={getNativeWindowHandle:()=>Buffer.alloc(8),getBounds:()=>({x:0,y:0,width:0,height:0})}
      const turn=new QwenTurn('fake',{capture,stop(){},caption(){},complete(){},
        ground(a,f){grounds++;return bridge.groundClick(a,f,screen)},
        async act(a,f){
          await perform(a,f,{driver,screen,panel,pointer:()=>{},signal:new AbortController().signal})
          if(animation){
            await js("document.querySelector('i').style.background='white'")
            await delay(100)
          }
        }
      },Socket,{manual:true})
      const event=(type,data={})=>turn.receive(JSON.stringify({type,...data}))
      try {
        turn.audio(Buffer.alloc(3200))
        turn.finish()
        await event('session.created')
        await event('session.updated')
        await event('input_audio_buffer.committed')
        const args={action:'click',x:norm(origin.x+210-bounds.x,bounds.width),y:norm(origin.y+110-bounds.y,bounds.height),target}
        await event('response.done',{response:{status:'completed',output:[
          {type:'function_call',call_id:'click',name:'desktop_action',arguments:JSON.stringify(args)}]}})
        const result=await js('document.title')
        console.log({mode,target,label,animation,grounds,point,result,screenChanged:turn.socket.result?.screenChanged})
        if(mode==='default') {
          assert.equal(grounds,1)
          assert.equal(result,animation || target==='另存为' ? 'miss' : 'hit')
          if (target==='另存为') assert.equal(point,undefined)
          if (animation) assert.equal(turn.socket.result.screenChanged,false)
        }
        assert.ok(turn.socket.result,'No tool result')
      } finally {turn.end()}
    }
  }
}
const timer=setTimeout(()=>app.exit(2),30000)
run().then(()=>finish(0),error=>{console.error(error);finish(1)})
function finish(code){
  clearTimeout(timer)
  bridge.close()
  app.exit(code)
}
