import { VoiceInterruption } from '../provider-broker/voice-interruption.mjs'

// Each renderer utterance has a single PCM destination. If the desktop is
// busy, the probe filters background speech without controlling the task.
export class SpeechInput {
  #probe
  #sequence = 0

  constructor(log, Probe = VoiceInterruption) {
    this.log = log
    this.Probe = Probe
  }

  close() {
    this.#probe?.close()
    this.#probe = null
  }

  begin(owner, key, at, generation) {
    const now = Date.now()
    const speechAt = Number.isFinite(at) && at <= now && now-at < 2000 ? at : now
    // A missing renderer finish must not forward a truncated sentence.
    if (this.#probe) {
      this.log('speech_discard',{reason:'missing_end'})
      this.close()
    }
    if (!owner?.working) return {speechAt}

    const probeId = ++this.#sequence
    this.#probe = new this.Probe({
      endpoint:owner.endpoint, key,
      context:owner.speechContext?.() || owner.goal,
      log:(event,data)=>owner.log(event,{...data,probeId})
    })
    owner.checkSpeech(this.#probe,{at:speechAt,generation,probeId})
  }

  audio(owner, data) {
    const destination = this.#probe ?? owner
    destination.audio(Buffer.from(data))
  }

  finish(owner) {
    if (this.#probe) {
      this.#probe.finish()
      this.#probe = null
      return true
    }
    if (!owner) return false
    this.log('speech_end',{phase:owner.phase})
    owner.finish()
    return true
  }
}
