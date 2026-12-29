import { SpeechGate } from '../agent/speech-gate.mjs'

const $ = id => document.getElementById(id)
const labels = {
  idle: ['点击说话', '开启连续对话'],
  starting: ['准备中', '取消'],
  listening: ['正在听', '结束连续对话 (Esc)'],
  busy: ['处理中', '说“停一下”暂停，说“小助手，补充一下…”补充条件。Esc 停止']
}
let stream, context, worklet, gate, epoch = 0
$('viewDialogue').onclick=()=>sky.viewDialogue()
$('recordDialogue').onchange=async()=>{
  const box=$('recordDialogue'),value=box.checked
  box.disabled=true
  try{
    if(!await sky.recordDialogue(value))throw Error()
    $('hint').textContent=value?'仅本机明文保存，可能包含隐私。':'已停止记录，已有对话文件保留。'
  }catch{
    box.checked=!value
    $('hint').textContent='对话记录设置保存失败。'
  }finally{box.disabled=false}
}
$('logs').onclick=()=>sky.logs()
$('progress').onclick=()=>sky.control('status')
$('toggle').onclick=()=>sky.control($('toggle').dataset.command)
sky.onTask(({running,saved})=>{
  $('progress').disabled=!saved && !running
  $('toggle').disabled=!saved && !running
  $('toggle').dataset.command=running?'pause':'resume'
  $('toggle').textContent=running?'暂停':'继续'
})
function state(mode) {
  $('bar').dataset.mode = mode
  $('state').textContent = labels[mode][0]
  $('mic').title = labels[mode][1]
  $('mic').setAttribute('aria-label', labels[mode][1])
  $('key').disabled = mode !== 'idle'

}
state('idle')
const hint = '语音交给千问，转写和画面交给 DeepSeek V4.1 Flash。'
function refreshModel(){
  const flash=$('model').value==='qwen3.8-omni-flash-realtime'
  $('workspace').required=flash
  $('workspaceBadge').textContent=flash?'3.8 必填 · 百炼控制台右上角查看':'3.5 可留空 · 使用默认接入点'
}
$('model').onchange=refreshModel
const exitButtons = document.querySelectorAll('.close')
function publishExitRegion(){
  const button=document.querySelector('#bar:not([hidden]) .close, #setup:not([hidden]) .close')
  if(!button)return sky.closeRegion(null)
  const {x,y,width,height}=button.getBoundingClientRect()
  sky.closeRegion({x,y,width,height,viewWidth:innerWidth,viewHeight:innerHeight})
}
const buttonLayout=new ResizeObserver(publishExitRegion)
for(const button of exitButtons){
  buttonLayout.observe(button)
  button.onclick=()=>sky.close()
}
window.addEventListener('resize',publishExitRegion)
sky.onPanel(({ open, saved, recording, model, workspace, override, effective, exitShortcut }) => {
  $('model').value=model
  $('workspace').value=workspace||''
  $('route').textContent=override?'环境优先 · '+effective:''
  $('token').required=!saved
  $('token').placeholder=saved?'已保存，留空沿用原密钥':'sk-…'
  refreshModel()
  $('recordDialogue').checked=!!recording
  $('bar').hidden = open
  $('setup').hidden = !open
  for(const button of exitButtons)button.title=exitShortcut?'退出助手 (Ctrl+Shift+F11)':'退出助手'
  publishExitRegion()
  $('back').hidden = !saved
  $('token').value = ''
  $('hint').className = ''
  $('hint').textContent = saved ? '密钥已保存。输入新密钥并保存后才会替换。' : hint
  if(open)$(saved?'model':'token').focus()
})
$('key').onclick = () => sky.settings(true)
$('back').onclick = () => sky.settings(false)
$('setup').onsubmit = async event => {
  event.preventDefault()
  $('save').disabled = true
  const result=await sky.save({key:$('token').value,model:$('model').value,workspace:$('workspace').value}).catch(()=>null)
  $('save').disabled=false
  if(!result?.ok){
    const errors={key:'请输入完整的 sk- 密钥。',workspace:'请填写业务空间 ID，请勿在此粘贴密钥或网址。',required:'3.8 Flash 需要北京业务空间 ID。'}
    $('hint').className='error'
    $('hint').textContent=errors[result?.error]||'未能保存设置，请重试。'
    $(result?.error==='key'?'token':'workspace').focus()
  }
}
function release() {
  ++epoch
  if (worklet) { worklet.port.onmessage = null; worklet.disconnect() }
  stream?.getTracks().forEach(track => track.stop())
  context?.close().catch(() => {})
  stream = context = worklet = null
}
sky.onIdle(() => { release(); state('idle') })
function stop(reason) {
  release()
  sky.stop(reason)
}
// The IPC state can arrive during the next word. The microphone, not the
// currently displayed state or socket, owns a segment until its end.
sky.onReady(() => { if (stream) state('listening') })
sky.onProcessing(() => { if (stream) state('busy') })
async function listen() {
  const id = ++epoch
  state('starting')
  try {
    if (!await sky.start()) { state('idle'); return }
    if (epoch !== id) { sky.stop(); return }
    const media = await navigator.mediaDevices.getUserMedia({ audio: {
      channelCount: 1, noiseSuppression: true, autoGainControl: true, echoCancellation: true
    } })
    if (epoch !== id) { media.getTracks().forEach(t => t.stop()); return }
    stream = media
    media.getAudioTracks()[0].onended = () => { if (id === epoch) stop('mic') }
    context = new AudioContext({ sampleRate: 16000 })
    await context.audioWorklet.addModule('../agent/pcm-worklet.js')
    if (epoch !== id) return
    worklet = new AudioWorkletNode(context, 'skydive-pcm16-16k')
    context.createMediaStreamSource(media).connect(worklet).connect(context.destination)
    gate = new SpeechGate({
      busy: ()=>$('bar').dataset.mode==='busy',
      begin: at => { sky.begin(at) },
      audio: chunk => sky.pcm(chunk),
      // Commit a full instruction only after the local silence interval.
      finish: () => { sky.finish() }
    })
    $('wave').style.setProperty('--level', '.14')
    worklet.port.onmessage = ({ data }) => {
      if (epoch !== id) return
      const pcm = new Int16Array(data.length)
      let sum = 0
      for (let i = 0; i < data.length; i++) {
        sum += data[i] ** 2
        pcm[i] = Math.round(Math.max(-1, Math.min(1, data[i])) * 32767)
      }
      const rms = Math.sqrt(sum / data.length)
      $('wave').style.setProperty('--level', Math.min(1, .14 + rms * 29))
      gate.push(new Uint8Array(pcm.buffer), rms)
    }
    await context.resume()
    if (epoch !== id) return
    state('listening')
    worklet.onprocessorerror = () => { if (epoch === id) stop('mic') }
  } catch { if (epoch === id) stop('mic') }
}
$('mic').onclick = () => {
  const mode = $('bar').dataset.mode
  if (mode === 'idle') listen()
  else stop()
}
