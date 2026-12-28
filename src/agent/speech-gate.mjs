// Process 100 ms blocks locally. Keep the beginning of a word while filtering
// isolated background clicks. A 1.5 s pause ends a turn so a user can think
// and resume without cutting the instruction in half.
const QUIET_BLOCKS = 15
export class SpeechGate {
  constructor({ begin, audio, finish, busy=()=>false }) {
    this.busy=busy
    this.begin = begin
    this.audio = audio
    this.finish = finish
    this.noise = .002
    this.buffer = []
    this.voice = this.quiet = this.length = 0
  }
  reset() {
    this.buffer=[]
    this.voice=this.quiet=this.length=0
  }
  push(chunk, rms) {
    // Once speech is underway use a lower release threshold for soft syllables.
    // Do not let the trailing silence teach the detector that speech is noise.
    const threshold=Math.min(.018,Math.max(.004,3.6*this.noise))
    const active=rms>(this.length?Math.max(.003,threshold*.72):threshold)
    if (!this.length) {
      this.buffer.push(chunk)
      if (this.buffer.length > 6) this.buffer.shift()
      if (!active) this.noise = .85 * this.noise + .15 * rms
      this.voice = active ? this.voice + 1 : 0
      // Short stop words must reach the interruption barrier.
      if (this.voice < 2) return
      this.spoken=this.voice
      this.interrupt=this.busy()
      // Timestamp the confirmed speech edge before IPC. The replay buffer
      // may contain silence and does not define the visual reference.
      this.begin(Date.now())
      for (const item of this.buffer) this.audio(item)
      this.length = this.buffer.length
      this.buffer = []
      return
    }
    this.audio(chunk)
    this.length++
    if(active)this.spoken++
    this.quiet = active ? 0 : this.quiet + 1
    if (this.quiet >= (this.interrupt?(this.spoken>=6?8:4):QUIET_BLOCKS) || this.length >= (this.interrupt?64:550)) {
      this.length = this.voice = this.quiet = 0
      this.finish()
    }
  }
}
