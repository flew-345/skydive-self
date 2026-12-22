import { SpeechGate } from '../agent/speech-gate.mjs'

const $ = id => document.getElementById(id)
const labels = {
  idle: ['点击说话', '开启连续对话'],
  starting: ['准备中', '取消'],
  listening: ['正在听', '结束连续对话 (Esc)'],
  busy: ['处理中', '可以直接说话打断，点击结束对话 (Esc)']
}
let stream, context, worklet, epoch = 0
function state(mode) {
  $('bar').dataset.mode = mode
  $('state').textContent = labels[mode][0]
  $('mic').title = labels[mode][1]
  $('mic').setAttribute('aria-label', labels[mode][1])
  $('key').disabled = mode !== 'idle'
}
state('idle')
const hint = '密钥在本机加密保存。开启后语音和主屏画面将发给千问。'
sky.onPanel(({ open, saved }) => {
  $('bar').hidden = open
  $('setup').hidden = !open
  $('back').hidden = !saved
  $('token').value = ''
  $('hint').className = ''
  $('hint').textContent = saved ? '密钥已保存。输入新密钥并保存后才会替换。' : hint
  $('save').textContent = saved ? '更换密钥' : '保存密钥'
  if (open) $('token').focus()
})
for (const button of document.querySelectorAll('.close')) button.onclick = () => sky.close()
$('key').onclick = () => sky.settings(true)
$('back').onclick = () => sky.settings(false)
$('setup').onsubmit = async event => {
  event.preventDefault()
  $('save').disabled = true
  const saved = await sky.save($('token').value).catch(() => false)
  $('save').disabled = false
  if (!saved) {
    $('hint').className = 'error'
    $('hint').textContent = '保存失败，请检查是否为完整的 sk- 密钥。'
    $('token').focus()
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
    const gate = new SpeechGate({
      begin: () => { state('listening'); sky.begin() },
      audio: chunk => sky.pcm(chunk),
      // Turn boundaries are detected by Qwen's semantic VAD. The local gate
      // only starts a turn and keeps a little pre-roll; it no longer commits.
      finish: () => { sky.finish() },
      busy: () => $('bar').dataset.mode === 'busy'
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
