const {preview}=require('./capture-preview.cjs')
function serve(parentPort,create){
  let session
  function close(){
    const old=session
    session=null
    old?.close()
  }
  process.on('exit',close)
  parentPort.on('message',m=>{
    if(m.stop){close();parentPort.close();return}
    try{
      const {width,height,since}=m
      session??=create(width,height)
      const start=performance.now()
      const deadline=start+(m.urgent?48:16)
      let r
      do{
        r=session.read(Math.max(0,Math.ceil(deadline-performance.now())),since)
      }while(r.skip&&performance.now()<deadline)
      if(!r.buffer){parentPort.postMessage({unchanged:true});return}
      const begin=performance.now()
      const scaled=preview(r.buffer,width,height)
      parentPort.postMessage({...r,...scaled,downsampleMs:performance.now()-begin},[r.buffer,scaled.small])
    }catch(e){
      close()
      parentPort.postMessage({error:true,hr:e.hr})
    }
  })
}
module.exports={serve}
if(require.main===module)serve(require('node:worker_threads').parentPort,require('./desktop-duplication.cjs').create)
