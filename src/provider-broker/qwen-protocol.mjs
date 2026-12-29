import { MODEL_PLUS as LEGACY_MODEL, MODEL_FLASH as PREFERRED_MODEL } from '../agent/model-config.mjs'

const DEFAULT_REGION = 'cn-beijing'
export function qwenEndpoint({ model = LEGACY_MODEL, workspaceId = '', region = DEFAULT_REGION } = {}) {
  const selected = String(model || (workspaceId ? PREFERRED_MODEL : LEGACY_MODEL)).trim()
  if (workspaceId) return `wss://${workspaceId}.${region}.maas.aliyuncs.com/api-ws/v1/realtime?model=${encodeURIComponent(selected)}`
  return `wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=${encodeURIComponent(selected)}`
}
// Never copy arbitrary provider text, IDs, or unknown codes into the log.
const knownCodes=new Set(['invalid_request_error','invalid_parameter','invalidparameter','invalidapikey',
  'input_audio_buffer_commit_empty','input_audio_buffer_empty','invalid_value','invalid_event',
  'rate_limit_exceeded','server_error','internalerror','internal_error','serviceunavailable',
  'quota_exceeded','accessdenied','authentication_error','insufficient_quota','throttling','arrearage'])
export function errorFields(error){
  const code=String(error?.code??error?.type??'').toLowerCase()
  const providerCode=knownCodes.has(code)?code:/^[45]\d\d$/.test(code)?code:code?'unknown':'missing'
  const text=code+' '+String(error?.message??'')
  const detail=/audio.{0,80}(empty|too short|too small|insufficient|too little|0 bytes)|empty.{0,40}audio/i.test(text)?'empty_audio':
    /turn queue overflow/i.test(text)?'turn_queue':
    /active response/i.test(text)?'active_response':undefined
  // Only group short, identifier-like unknown error classes. Never hash
  // a provider message, request id or free text.
  let errorGroup
  if(providerCode==='unknown' && /^[a-z][a-z_\.]{2,48}$/.test(code)){
    errorGroup=0
    for(const ch of code)errorGroup=(Math.imul(31,errorGroup)+ch.charCodeAt(0))>>>0
  }
  return {providerCode,detail,...(errorGroup==null?{}:{errorGroup})}
}
export function failure(code) {
  if (/arrear/i.test(code)) return '百炼账户欠费或服务已暂停，请检查账户状态后再试'
  if (/401|403|auth|invalid.*key|accessdenied/i.test(code)) return '请检查百炼北京地域的 API Key 和模型权限'
  if (/429|quota|limit/i.test(code)) return '百炼额度不足或请求频繁，请稍后再试'
  return '千问暂时无法响应，请稍后再试'
}
