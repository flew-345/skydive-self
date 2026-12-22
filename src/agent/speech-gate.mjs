// Process 100 ms blocks locally. Keep the beginning of a word while filtering
// isolated background clicks. A 1.5 s pause ends a turn so a user can think
// and resume without cutting the instruction in half.
const QUIET_BLOCKS = 15
export class SpeechGate {
  constructor({ begin, audio, finish, busy }) {
    this.begin = begin
    this.audio = audio
    this.finish = finish
    this.isBusy = busy || (() => false)
    this.noise = .002
    this.buffer = []
    this.voice = this.quiet = this.length = 0
  }
  push(chunk, rms) {
    const busy = this.isBusy()
    const threshold = busy
      ? Math.max(.03, Math.min(.06, 5 * this.noise))
      : Math.min(.018, Math.max(.004, 3.6 * this.noise))
    const active = rms > threshold
    if (!this.length) {
      this.buffer.push(chunk)
      if (this.buffer.length > 6) this.buffer.shift()
      if (!active) this.noise = .85 * this.noise + .15 * rms
      this.voice = active ? this.voice + 1 : 0
      // Interrupting an executing task needs stronger and longer evidence than
      // starting from idle. Music, fans and speaker bleed otherwise abort tasks.
      if (this.voice < (busy ? 5 : 2)) return
      this.begin()
      for (const item of this.buffer) this.audio(item)
      this.length = this.buffer.length
      this.buffer = []
      return
    }
    this.audio(chunk)
    this.length++
    this.quiet = active ? 0 : this.quiet + 1
    if (this.quiet >= QUIET_BLOCKS || this.length >= 550) {
      this.length = this.voice = this.quiet = 0
      this.finish()
    }
  }
}
