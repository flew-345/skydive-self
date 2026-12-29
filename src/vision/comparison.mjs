import {sensitive} from '../native/uia.mjs'

export function canCompare(action){
  return ['click','scroll','wait','move','drag'].includes(action.name) &&
    !sensitive.test(action.target||'') && !/密码|口令|密钥|验证码|password|passcode|api[ _-]?key/i.test(action.target||'')
}
