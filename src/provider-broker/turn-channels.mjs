import { SpeechCommit } from './speech-commit.mjs'

// Single routing boundary. The speech socket receives PCM and transcription
// settings only. Desktop images and tool receipts stay with the decision client.
export class TurnChannels {
  speech = new SpeechCommit()

  constructor(decisions) {
    this.decisions = decisions
  }

  get voice() { return this.speech.pending }

  reset() {
    this.speech = new SpeechCommit()
    this.decisions.reset()
  }

  // Keep the R2 reset boundary explicit, so changing connection lifetime is
  // independent of the DeepSeek request format and the ASR event ordering.
  stop() { this.decisions.stop() }

  route(type, data, source) {
    if (type === 'session.update') {
      const {modalities, turn_detection, input_audio_transcription, audio} = data.session
      return {session:{modalities, turn_detection, input_audio_transcription, audio}}
    }
    if (type === 'input_audio_buffer.append') return this.speech.append(source) ? data : undefined
    if (type === 'input_audio_buffer.commit' || type === 'input_audio_buffer.clear') return data
    if (type === 'input_image_buffer.append' || type === 'conversation.item.create') {
      this.decisions.collect(type, data)
      return
    }
    throw Error('Unknown outbound event: ' + type)
  }
}
