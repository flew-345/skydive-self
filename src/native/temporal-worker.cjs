const {parentPort}=require('node:worker_threads')
const {Sequence,luma}=require('./temporal.cjs')
const memory=new Sequence()
parentPort.on('message',m=>{
  const start=performance.now()
  let result
  if(m.kind==='frame'){
    result=memory.append({id:m.id,at:m.at,gray:luma(m)},true)
  }else if(m.kind==='trace'){
    result=memory.query(m)
  }else if(m.kind==='center'){
    try{
      const {estimate}=require('./center-probe.cjs')
      result={first:estimate(m.a),second:m.b?estimate(m.b):undefined,pair:!!m.b}
    }catch{result={failed:true}}
  }else throw Error('analysis request')
  parentPort.postMessage({...result,elapsed:Math.round(performance.now()-start)})
})
