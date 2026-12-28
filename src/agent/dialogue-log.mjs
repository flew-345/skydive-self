import fs from 'node:fs'
import path from 'node:path'

function redact(text){
  const compact=text.normalize('NFKC').replace(/\s/g,'')
  if(/密码|口令|验证码|密钥|私钥|令牌|银行卡号|身份证号|password|passcode|api[_-]?key|bearer|token|sk[-_][a-z0-9]|(?:\d[- ]*){11,}/i.test(compact))
    return '[疑似敏感内容已隐藏]'
  return text.slice(0,4000)+(text.length>4000?'…[截断]':'')
}

// Opt-in user dialogue and bounded advisor exchanges. Never log images or hidden reasoning.
export function dialogueLog(dir,run=Date.now()){
  const flag=path.join(dir,'dialogue.enabled')
  const file=path.join(dir,'dialogue.jsonl')
  let enabled=false,seq=0
  try{enabled=fs.readFileSync(flag,'utf8').trim()==='1'}catch{}
  return {
    file,
    get enabled(){return enabled},
    set(value){
      if(typeof value!=='boolean')return false
      try{
        fs.writeFileSync(flag,value?'1':'0')
        enabled=value
        return true
      }catch{return false}
    },
    append({turn,round,job,step,role,kind,text,discussion,stage,model}){
      if(!enabled || !['user','assistant','advisor','system'].includes(role) || typeof text!=='string'||!text.trim())return
      try{
        const row={time:new Date().toISOString(),run,seq:++seq,turn,round,job,step,role,kind,text:redact(text.trim())}
        if(Number.isSafeInteger(discussion)){
          row.discussion=discussion
          if(['think','help','resolve','repair','reflect','disconnect'].includes(stage))row.stage=stage
          if(['deepseek-v4.1-flash','qwen4-max'].includes(model))row.model=model
        }
        const line=JSON.stringify(row)+'\n'
        const size=fs.statSync(file,{throwIfNoEntry:false})?.size||0
        if(size+Buffer.byteLength(line)>1024*1024)fs.renameSync(file,file+'.1')
        fs.appendFileSync(file,line,'utf8')
        return true
      }catch{return false}
    }
  }
}
