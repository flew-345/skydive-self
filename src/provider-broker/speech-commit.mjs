// Match only the final ASR item to its actual audio commit. Silence and history
// accompany an observation and must never turn into a new utterance.
export class SpeechCommit {
  #committed
  #transcript
  pending = false

  append(source) {
    if (source === 'silence' || source === 'history') return false
    this.pending = true
    return true
  }

  accept(event) {
    if (event.type === 'input_audio_buffer.committed') this.#committed = event
    else if (event.type === 'conversation.item.input_audio_transcription.completed') this.#transcript = event
    else return

    const commit = this.#committed
    const transcript = this.#transcript
    if (!commit || !transcript) return
    this.#transcript = undefined
    if (commit.item_id && transcript.item_id && commit.item_id !== transcript.item_id) return
    this.pending = false
    this.#committed = undefined
    const text = transcript.transcript?.trim()
    if (!text) throw Error('empty_speech')
    return {...commit, recognized:text}
  }
}
