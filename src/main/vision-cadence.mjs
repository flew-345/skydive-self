// Local scheduling only. No change to cloud frame cadence, action timing,
// explicit reads or the lifetime of screen capture. Use a short decay after
// motion so that a static intermediate frame does not end a burst.
export class VisionCadence {
  hotUntil=0
  ready=false
  delay(frame,now,blocked=false){
    if(frame && !frame.nativeCapture && frame.captureRoute!=='idle'){
      this.ready=false
      this.hotUntil=0
      return
    }
    if(frame?.nativeCapture)this.ready=true
    if(!this.ready)return
    if(frame?.change>.002)this.hotUntil=now+300
    const hot=now<this.hotUntil
    const base=hot?50:110
    const cost=frame?.captureMs??0
    // Do not keep the driver permanently busy when time spent rises.
    return Math.max(base,blocked?130:0,Math.min(230,cost*1.4))
  }
}
