// Run with Electron. No real audio, model requests, desktop images or input.
import { app, BrowserWindow, desktopCapturer, globalShortcut, nativeImage } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-check-'))
app.setPath('userData', temp)
process.env.SKYDIVE_CAPTURE='electron'
let preview
const register=globalShortcut.register.bind(globalShortcut)
globalShortcut.register=(key,callback)=>{
  if(key==='Control+Shift+F8'){preview=callback;return true}
  return register(key,callback)
}
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
const sample=Buffer.alloc(44+32000*6)
sample.write('RIFF')
sample.writeUInt32LE(sample.length-8,4)
sample.write('WAVEfmt ',8)
sample.writeUInt32LE(16,16)
sample.writeUInt16LE(1,20)
sample.writeUInt16LE(1,22)
sample.writeUInt32LE(16000,24)
sample.writeUInt32LE(32000,28)
sample.writeUInt16LE(2,32)
sample.writeUInt16LE(16,34)
sample.write('data',36)
sample.writeUInt32LE(sample.length-44,40)
for(let i=0;i<16000;i++)sample.writeInt16LE(Math.round(13000*Math.sin(i*.16)),44+i*2)
fs.writeFileSync(path.join(temp,'speech.wav'),sample)
app.commandLine.appendSwitch('use-file-for-fake-audio-capture',path.join(temp,'speech.wav')+'%noloop')
let audio = 0
globalThis.testAudio = () => audio++
registerHooks({ resolve(specifier, context, next) {
  if (specifier !== 'ws') return next(specifier, context)
  const code = `import { EventEmitter } from 'node:events'
    export class WebSocket extends EventEmitter {
      constructor(url) { super(); this.url=url; globalThis.testSockets??=[]; globalThis.testSockets.push(url); this.audio = 0; this.vad = false; this.event('session.created') }
      event(type,data={}) { setTimeout(()=>this.emit('message',JSON.stringify({type,...data})),15) }
      send(raw) {
        const e=JSON.parse(raw)
        if(e.type==='session.update'){this.vad=e.session?.turn_detection?.type==='semantic_vad';this.event('session.updated')}
        if(e.type==='input_audio_buffer.append'){
          globalThis.testAudio()
          // Simulate server VAD auto-commit after a short burst of speech.
          if(this.vad && ++this.audio===4){this.audio=0;this.event('input_audio_buffer.committed');this.event('response.done',{response:{status:'completed',output:[{type:'message',content:[{text:'已收到语音。'}]}]}})}
        }
        if(e.type==='input_audio_buffer.commit')this.event('input_audio_buffer.committed')
        if(e.type==='response.create'){
          this.event('response.text.delta',{delta:'已收到语音。'})
          this.event('response.done',{response:{status:'completed',output:[]}})
        }
      }
      terminate() {}
    }`
  return { url: 'data:text/javascript,'+encodeURIComponent(code), shortCircuit:true }
}})
desktopCapturer.getSources = async () => [{ display_id: String((await import('electron')).screen.getPrimaryDisplay().id),
  thumbnail: nativeImage.createFromBitmap(Buffer.alloc(100*100*4,255), {width:100,height:100}) }]
app.on('web-contents-created', (_,wc) => wc.on('console-message',details => {if(details.level==='error')console.log('renderer',details.message,details.sourceId,details.lineNumber)}))
const until = async (fn, label) => {
  for (let i=0;i<75;i++) { if(await fn())return; await delay(80) }
  throw Error('Timeout: '+label)
}
const watchdog=setTimeout(()=>app.exit(2),22000)
async function run() {
try {
  const archive = process.argv[2]
  await import(archive ? pathToFileURL(path.join(archive,'src/main/index.mjs')).href : '../src/main/index.mjs')
  await app.whenReady()
  let panel
  await until(()=>{ panel=BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Skydive Self');return panel?.isVisible() },'setup')
  const overlay=BrowserWindow.getAllWindows().find(w=>w!==panel && w.getTitle()==='Skydive 字幕')
  const checklist=BrowserWindow.getAllWindows().find(w=>w.getTitle()==='Skydive 任务清单')
  assert(overlay && checklist)
  checklist.webContents.send('checklist', { hasPlan:true, goal:'关闭后台应用', revision:2, status:'in_progress',
    steps:[{text:'找到入口',status:'done'},{text:'关闭',status:'active'},{text:'确认',status:'pending'}], active:1, detail:'' })
  await until(()=>checklist.webContents.executeJavaScript("document.querySelector('#goal').textContent==='关闭后台应用' && document.querySelectorAll('#steps li').length===3"),'checklist render')
  checklist.webContents.send('checklist', { hasPlan:true, goal:'长任务', revision:3, status:'in_progress',
    steps:Array.from({length:16},(_,i)=>({text:'步骤'+i,status:i<12?'done':i===12?'active':'pending'})),active:12,detail:'' })
  await until(()=>checklist.webContents.executeJavaScript("document.querySelectorAll('#steps li').length===8 && document.querySelector('#steps [data-status=active] .text')?.textContent==='步骤12' && document.querySelector('#revision').textContent.includes('/ 16')"),'checklist window follows progress')
  const js=source=>panel.webContents.executeJavaScript(source,true)
  const text=()=>overlay.webContents.executeJavaScript("document.querySelector('#caption').textContent")
  const shot=async name=>{
    await delay(300)
    fs.writeFileSync(path.join(temp,name+'.png'),(await panel.webContents.capturePage()).toPNG())
  }
  console.log('UI images',temp)
  await until(()=>js('!document.querySelector("#setup").hidden'),'render')
  await shot('setup')
  assert.equal(await js('document.querySelector("#model").value'),'qwen3.8-omni-flash-realtime')
  assert.equal(await js('document.querySelector("#workspace").required && !document.querySelector("#workspace").disabled'),true)
  await js('document.querySelector("#token").value="sk-dummy-dummy-12345";document.querySelector("#save").click()')
  await until(()=>js('document.querySelector("#hint").className==="error" && !document.querySelector("#setup").hidden'),'workspace required')
  assert.match(await js('document.querySelector("#hint").textContent'),/业务空间/)
  assert(!fs.existsSync(path.join(temp,'qwen.key')))
  assert(!fs.existsSync(path.join(temp,'qwen.model')))
  await js('document.querySelector("#workspace").value="bad workspace";document.querySelector("#save").click()')
  await until(()=>js('document.querySelector("#hint").textContent.includes("格式")'),'workspace invalid')
  assert(!fs.existsSync(path.join(temp,'qwen.key')))
  await js('document.querySelector("#workspace").value="ws-demo-12345";document.querySelector("#save").click()')
  await until(()=>js('!document.querySelector("#bar").hidden'),'save')
  assert(!fs.readFileSync(path.join(temp,'qwen.key')).includes('sk-dummy'))
  assert.equal(fs.readFileSync(path.join(temp,'qwen.model'),'utf8'),'qwen3.8-omni-flash-realtime')
  assert.equal(fs.readFileSync(path.join(temp,'qwen.workspace'),'utf8'),'ws-demo-12345')
  assert.equal(await js('document.querySelector("#modelBadge").textContent'),'3.8 Flash')
  await shot('bar')
  assert.equal(panel.isFocused(), false)
  console.log('Compact bounds',panel.getBounds(),'focus',panel.isFocused(), 'overlay',overlay.getBounds())
  await js('document.querySelector("#mic").click()')
  await delay(2200)
  console.log('Microphone',await js('document.querySelector("#bar").dataset.mode'),audio,'status',await text())
  assert(audio>1)
  assert(globalThis.testSockets.at(-1).startsWith('wss://ws-demo-12345.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime'))
  await until(async()=>await text()==='已收到语音。','captions')
  assert(globalShortcut.isRegistered('Escape'))
  assert.equal(await js('document.querySelector("#bar").dataset.mode'),'listening')
  assert.equal(typeof preview==='function',process.env.SKYDIVE_VISION_DEBUG==='1')
  let viewer
  if(preview){
    preview()
    await until(async()=>{
      viewer=BrowserWindow.getAllWindows().find(w=>![panel,overlay,checklist].includes(w))
      return viewer?.webContents.executeJavaScript('document.images[0]?.naturalWidth===100')
    },'preview')
    console.log('In-memory preview OK')
  }
  await js('document.querySelector("#mic").click()')
  await until(async()=>await text()==='已停止','cancel')
  assert(!globalShortcut.isRegistered('Escape'))
  if(viewer)assert(viewer.isDestroyed())
  const encrypted=fs.readFileSync(path.join(temp,'qwen.key'))
  await js('document.querySelector("#key").click()')
  await until(()=>js('!document.querySelector("#setup").hidden'),'key settings')
  assert.equal(await js('document.querySelector("#token").value'),'')
  assert.equal(await js('document.querySelector("#model").value'),'qwen3.8-omni-flash-realtime')
  assert.equal(await js('document.querySelector("#workspace").value'),'ws-demo-12345')
  assert.equal(await js('document.querySelector("#token").required'),false)
  await js('document.querySelector("#model").value="qwen3.5-omni-plus-realtime";document.querySelector("#model").dispatchEvent(new Event("change",{bubbles:true}))')
  assert.equal(await js('document.querySelector("#workspace").disabled && !document.querySelector("#workspace").required'),true)
  await shot('setup-plus')
  await js('document.querySelector("#save").click()')
  await until(()=>js('!document.querySelector("#bar").hidden'),'switch plus')
  assert.equal(fs.readFileSync(path.join(temp,'qwen.model'),'utf8'),'qwen3.5-omni-plus-realtime')
  assert.equal(fs.readFileSync(path.join(temp,'qwen.workspace'),'utf8'),'ws-demo-12345')
  assert.deepEqual(fs.readFileSync(path.join(temp,'qwen.key')),encrypted)
  assert.equal(await js('document.querySelector("#modelBadge").textContent'),'3.5 Plus')
  await js('document.querySelector("#modelBadge").click()')
  await until(()=>js('!document.querySelector("#setup").hidden'),'badge opens model settings')
  assert.equal(await js('document.querySelector("#model").value'),'qwen3.5-omni-plus-realtime')
  assert.equal(await js('document.querySelector("#workspace").value'),'ws-demo-12345')
  await js('document.querySelector("#model").value="qwen3.8-omni-flash-realtime";document.querySelector("#model").dispatchEvent(new Event("change",{bubbles:true}))')
  assert.equal(await js('document.querySelector("#workspace").required && !document.querySelector("#workspace").disabled'),true)
  await js('document.querySelector("#workspace").value="";document.querySelector("#save").click()')
  await until(()=>js('document.querySelector("#hint").className==="error" && !document.querySelector("#setup").hidden'),'flash workspace required again')
  assert.equal(fs.readFileSync(path.join(temp,'qwen.model'),'utf8'),'qwen3.5-omni-plus-realtime')
  assert.equal(fs.readFileSync(path.join(temp,'qwen.workspace'),'utf8'),'ws-demo-12345')
  await js('document.querySelector("#workspace").value="ws-demo-12345";document.querySelector("#save").click()')
  await until(()=>js('!document.querySelector("#bar").hidden'),'switch back flash')
  assert.equal(fs.readFileSync(path.join(temp,'qwen.model'),'utf8'),'qwen3.8-omni-flash-realtime')
  assert.equal(await js('document.querySelector("#modelBadge").textContent'),'3.8 Flash')
  for (let n=0; n<3; n++) {
    await js('document.querySelector("#back").click()')
    await until(()=>js('!document.querySelector("#bar").hidden'),'dismiss')
    assert.equal(panel.isFocused(), false)
    await js('document.querySelector("#key").click()')
    await until(()=>js('!document.querySelector("#setup").hidden'),'reopen')
  }
  assert.deepEqual(fs.readFileSync(path.join(temp,'qwen.key')),encrypted)
  clearTimeout(watchdog)
  console.log('Smoke passed. Closing panel.')
  panel.close()
} catch (err) { console.error(err); app.exit(1) }
}
run()
