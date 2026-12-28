import {TaskManager} from '../agent/task-state.mjs'

// Desktop ownership survives mic turns, provider rotations and task revisions.
// All handoffs come through the same path, including manual resume.
export class AgentRuntime {
  manager=new TaskManager()
  connection=null
  constructor({open,enabled,onFailure}){
    this.open=open
    this.enabled=enabled
    this.onFailure=onFailure
  }
  attach(connection,job,voice,original){
    if(this.connection || !this.enabled())throw Error('Busy or inactive')
    this.connection=connection
    if(job)connection.restore(job,voice,original)
  }
  detach(){
    const old=this.connection
    this.connection=null
    return old
  }
  continue=(job,epoch,voice,original,edit,carry)=>{
    if(this.connection || !this.enabled() || !this.manager.canAttach(job,epoch))return false
    try{
      this.open(job,voice,original,{edit})
      if(this.connection?.job!==job)throw Error('Task was not attached')
      if(carry)this.connection.adoptSpeech(carry)
      return true
    }catch{
      this.detach()?.end()
      job.status='paused'
      this.onFailure?.()
      return false
    }
  }
}
