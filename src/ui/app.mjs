import { SpeechGate } from '../agent/speech-gate.mjs'
import { MODEL_FLASH, MODEL_LABELS, normalizeModel } from '../agent/model-config.mjs'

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
  $('modelBadge').disabled = mode !== 'idle'
}
state('idle')
const hint = '业务空间 ID 在百炼控制台右上角或「业务空间管理」查看；密钥仅在本机加密保存。'
function showModel(model, overridden = false) {
  const label = MODEL_LABELS[normalizeModel(model)] ?? '自定义'
  $('modelBadge').textContent = label
  $('modelBadge').title = overridden ? '模型受环境变量覆盖，点击查看设置' : '模型设置'
  $('modelBadge').setAttribute('aria-label', '模型设置：' + label)
}
function updateModelFields() {
  const flash = $('model').value === MODEL_FLASH
  $('workspace').required = flash
  $('workspace').disabled = !flash
  $('workspaceBadge').textContent = flash ? '3.8 Flash 必填' : '3.5 Plus 不需要'
}
sky.onPanel(panel => {
  const { open, saved, envOverride } = panel
  $('bar').hidden = open
  $('setup').hidden = !open
  $('back').hidden = !saved
  $('token').value = ''
  $('token').required = !saved
  $('hint').className = ''
  showModel(panel.effectiveModel, Boolean(envOverride))
  $('save').textContent = saved ? '保存设置' : '保存配置'
  if (!open) return
  $('model').value = normalizeModel(panel.model) || MODEL_FLASH
  $('workspace').value = panel.workspaceId ?? ''
  updateModelFields()
  if (envOverride) $('hint').textContent = '当前模型由环境变量覆盖；界面保存会在移除覆盖后生效。'
  else $('hint').textContent = saved ? '已保存。API Key 留空则保留原密钥。' : hint
  const first = $('model').value === MODEL_FLASH ? $('workspace') : $('token')
  first.focus()
})
for (const button of document.querySelectorAll('.close')) button.onclick = () => sky.close()
$('key').onclick = () => sky.settings(true)
$('modelBadge').onclick = () => sky.settings(true)
$('back').onclick = () => sky.settings(false)
$('model').onchange = () => {
  updateModelFields()
  if ($('model').value === MODEL_FLASH) $('workspace').focus()
}
$('setup').onsubmit = async event => {
  event.preventDefault()
  $('save').disabled = true
  const result = await sky.save({
    key: $('token').value,
    model: $('model').value,
    workspace: $('workspace').value,
  }).catch(() => null)
  $('save').disabled = false
  if (!result?.ok) {
    const messages = {
      key_invalid: '保存失败，请填写完整的 sk- API Key。',
      workspace_required: '使用 3.8 Flash 前，请填写北京业务空间 ID。',
      workspace_invalid: '业务空间 ID 格式不正确，应类似 llm-… 或 ws-…。',
      model_invalid: '请选择支持的模型。',
      save_failed: '保存失败，请检查本机加密存储后重试。',
    }
    $('hint').className = 'error'
    $('hint').textContent = messages[result?.error] ?? messages.save_failed
    if (result?.error?.startsWith('workspace')) $('workspace').focus()
    else if (result?.error === 'key_invalid') $('token').focus()
    else $('model').focus()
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
