import { failure } from '../provider-broker/qwen-protocol.mjs'
import { MediaTrace } from '../provider-broker/media-trace.mjs'

// WebSocket lifecycle, reconnect eligibility and timeouts. No model tool parsing.
export function clearOutage(turn) {
  clearTimeout(turn.retryTimer)
  turn.outage=null
}

export function linkProgress(turn) {
  if(!turn.outage)return
  turn.log('link_restored',{count:turn.outage.attempts,duration:Date.now()-turn.outage.start})
  clearOutage(turn)
}

export function transportLost(turn, message,cause='connection_lost') {
  if(['closed','backoff'].includes(turn.phase))return
  turn.log('transport_lost',{cause})
  // Only resume from a stable boundary. No unfinished model output or OS
  // operation is cached for replay. A new socket always gets a fresh frame.
  const boundary=turn.phase==='committing'||(turn.phase==='reply'&&turn.awaitingReply)
  const handshake=turn.outage && ['connecting','configuring'].includes(turn.phase)
  const retryEdit=turn.mayRetryEdit
  if(!(boundary||handshake)||!turn.manager||turn.control||turn.pendingControl||(turn.pendingVoiceEdit&&!retryEdit)||
     turn.inFlight||turn.job.uncertain||turn.sessionChange||!turn.frame?.foreground||
     !turn.job.active||turn.goal.length>1200||turn.ownerEpoch!==turn.task.epoch||
     (!turn.goal&&!turn.hooks.voiceContext))return turn.stopFor(cause,message)
  if(retryEdit){
    turn.editRetried=true
    turn.revisionVoice=turn.editAudio
    turn.log('voice_retry',{speechId:turn.speechEntry.id,cause})
  }
  if(!turn.outage){
    turn.outage={start:Date.now(),attempts:0}
    if(turn.goal && !turn.planControl)void turn.advise('disconnect',turn.frame,
      '连接意外中断。结合最近操作和前后画面，指出已经实现、仍待核实的部分及下一步建议。')
  }
  const outage=turn.outage
  const delay=outage.attempts?Math.min(8000,1000*2**(outage.attempts-1)):0
  if(Date.now()-outage.start+delay>=45000)
    return turn.stopFor('reconnect_failed','连接持续不稳定，已保留任务进度。网络恢复后可继续。')
  turn.manager.save(turn,'running')
  turn.recovering=turn.continuing=true
  turn.vadEnabled=false
  turn.phase='backoff'
  clearTimeout(turn.timer)
  clearInterval(turn.heartbeat)
  const retry=()=>{
    if(turn.phase!=='backoff'||turn.outage!==outage)return
    if(turn.ownerEpoch!==turn.task.epoch||turn.control)return turn.end(null,true,'revision')
    if(turn.pendingControl)return turn.applyControl()
    outage.attempts++
    turn.log('reconnect',{auto:true,count:outage.attempts})
    try{turn.connect()}catch{turn.stopFor('reconnect_failed','无法重新连接，已保留任务进度。')}
  }
  if(!delay){
    turn.hooks.caption?.('连接中断，正在重新核对任务和窗口…')
    return retry()
  }
  turn.hooks.caption?.('连接不稳定，'+delay/1000+' 秒后重连，任务进度已保留。')
  turn.socket.terminate()
  turn.log('reconnect_wait',{duration:delay})
  turn.retryTimer=setTimeout(retry,delay)
}

export function openSocket(turn, key, Socket) {
  turn.channels.reset()
  clearInterval(turn.heartbeat)
  turn.awaitingReply=false
  turn.phase = 'connecting'
  turn.turnCount = 0
  turn.socketResponses=new Set()
  turn.partialReply=false
  turn.media = new MediaTrace()
  turn.log('socket_open')
  const previous = turn.socket
  const socket = turn.socket = new Socket(turn.endpoint, {
    headers: { Authorization: 'Bearer ' + key }, handshakeTimeout: 12000,
    perMessageDeflate: false, maxPayload: 2 * 1024 * 1024
  })
  previous?.terminate()
  // Keep idle WebSocket paths active without submitting media or model turns.
  socket.on('open',()=>{
    if(socket!==turn.socket||turn.phase==='closed'||typeof socket.ping!=='function')return
    turn.heartbeat=setInterval(()=>{
      if(socket!==turn.socket||socket.readyState!==1||turn.phase==='ready')return
      try{socket.ping()}catch{turn.log('socket_error',{reason:'ping'})}
    },20000)
    turn.heartbeat.unref?.()
  })
  socket.on('unexpected-response', (req, res) => {
    res.resume()
    if (socket !== turn.socket || turn.phase==='backoff') return
    turn.log('service_error',{httpStatus:res.statusCode,reason:'handshake'})
    if(turn.outage && [502,503,504].includes(res.statusCode))return turn.transportLost('千问暂时不可用','provider_http')
    turn.stopFor('provider_http',failure(String(res.statusCode)))
  })
  socket.on('error', error=>{
    if(socket!==turn.socket||['closed','backoff'].includes(turn.phase))return
    const codes={ENOTFOUND:'dns',EAI_AGAIN:'dns',ECONNRESET:'reset',ECONNREFUSED:'refused',ETIMEDOUT:'timeout',ENETUNREACH:'unreachable'}
    turn.log('socket_error',{reason:codes[error?.code]||'transport',...turn.media.info()})
    turn.transportLost('无法连接千问，请检查网络或密钥')
  })
  socket.on('close', (code, reason) => {
    if (socket !== turn.socket || turn.phase==='backoff') return
    turn.log('socket_closed',{closeCode:code})
    if (/unauthorized|forbidden|invalid.?api.?key|access.?denied/i.test(String(reason)))
      return turn.stopFor('auth',failure('401'))
    if (/arrear/i.test(String(reason)))return turn.stopFor('arrears',failure('arrears'))
    if (/quota|rate.limit/i.test(String(reason))) {
      return turn.stopFor('quota',turn.steps ? '千问配额受限，已暂停。请先核对已执行的操作。' : '千问配额受限，请稍后再试或检查百炼配额。')
    }
    turn.transportLost('千问连接已断开，请再试一次')
  })
  socket.on('message', raw => {
    if (socket !== turn.socket || turn.phase==='backoff') return
    turn.receive(raw).catch(() => socket===turn.socket && turn.stopFor('provider_payload','千问返回了无法识别的内容，操作已停止'))
  })
  turn.timeout(16000)
}

export function timeout(turn, ms) {
  clearTimeout(turn.timer)
  turn.timer = setTimeout(() => {
    turn.log('timeout_expired',{duration:ms,...turn.media.info()})
    const message='等待超时，请再试一次'
    if(turn.phase==='committing'||(turn.phase==='reply'&&turn.awaitingReply)||
       (turn.outage&&['connecting','configuring'].includes(turn.phase)))return turn.transportLost(message,'timeout')
    turn.stopFor('timeout',message)
  },ms)
}

export async function setTurnDetection(turn, enabled) {
  if (turn.phase === 'closed' || !turn.autoVad || turn.vadEnabled === enabled) return
  turn.send('input_audio_buffer.clear')
  await new Promise(resolve => setTimeout(resolve, 80))
  if (turn.phase === 'closed') throw Error('closed')
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (turn.sessionChange) { turn.sessionChange = null; reject(Error('session update timeout')) }
    }, 12000)
    turn.log('vad_change',{auto:Boolean(enabled)})
    turn.sessionChange = { enabled: Boolean(enabled), resolve, reject, timer }
    turn.send('session.update', { session: turn.sessionOptions(Boolean(enabled)) })
  })
  if (turn.phase === 'closed') throw Error('closed')
  turn.vadEnabled = Boolean(enabled)
}
