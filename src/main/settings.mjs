import fs from 'node:fs'
import path from 'node:path'
import {MODEL_FLASH,normalizeModel,normalizeWorkspace} from '../agent/model-config.mjs'

export function validateSettings(input,hasKey){
  if(typeof input?.key!=='string'||typeof input.workspace!=='string'||!normalizeModel(input.model))return {error:'invalid'}
  const key=input.key.trim()
  if((!key && !hasKey)||(key && !/^sk-[a-zA-Z0-9._-]{8,512}$/.test(key)))return {error:'key'}
  const workspace=normalizeWorkspace(input.workspace)
  if(input.workspace.trim() && !workspace)return {error:'workspace'}
  if(input.model===MODEL_FLASH && !workspace)return {error:'required'}
  return {key,workspace,model:input.model}
}

// Stage all files before replacing any existing setting. Key bytes are already encrypted.
export function writeSettings(dir,{model,workspace},encrypted){
  const files=[['qwen.model',model],['qwen.workspace',workspace]]
  if(encrypted)files.push(['qwen.key',encrypted])
  const staged=[],changed=[]
  try{
    for(const [name,value] of files){
      const file=path.join(dir,name)
      const old=fs.existsSync(file)?fs.readFileSync(file):null
      if((!old && !value)||old?.equals(Buffer.from(value)))continue
      const temp=file+'.new'
      fs.writeFileSync(temp,value,{flag:'wx'})
      staged.push({file,temp,old})
    }
    for(const entry of staged){
      fs.renameSync(entry.temp,entry.file)
      changed.push(entry)
    }
  }catch(error){
    for(const {file,old} of changed.reverse()){
      if(old)fs.writeFileSync(file,old)
      else fs.rmSync(file,{force:true})
    }
    throw error
  }finally{
    for(const {temp} of staged)fs.rmSync(temp,{force:true})
  }
}
