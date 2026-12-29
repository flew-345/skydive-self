// One instance per connection. Only metadata enters diagnostic records.
// Private image identity is scoped to a single media commit, not the task.
const frameFields = [
  'frameId','captureMs','sourceMs','sampleMs','previewMs','intervalMs','resizeMs','encodeMs',
  'jpegQuality','jpegBytes','encodeAttempts','reduced','nativeCapture','presentLagMs','scaleWorkerMs'
]

export class MediaTrace {
  #requests = new Map()
  #lastRequest
  #lastImage
  #lastWindow
  #stats

  constructor() { this.reset() }

  reset() {
    this.#lastImage = this.#lastWindow = null
    this.#stats = {audioBytes:0, images:0, audioSource:'none', spokenMs:0}
  }

  get audioBytes() { return this.#stats.audioBytes }
  get images() { return this.#stats.images }
  get audioSource() { return this.#stats.audioSource }
  get imageAudioAt() { return this.#stats.imageAudioAt }

  setTail(bytes) { this.#stats.tailMs = Math.round(bytes/32) }

  repeated(frame) {
    return this.images > 0 && this.#lastImage === frame.image && this.#lastWindow === frame.foreground
  }

  frame(frame) {
    this.#lastImage = frame.image
    this.#lastWindow = frame.foreground
    const stats = this.#stats
    for (const key of frameFields) stats[key] = frame[key]
    stats.visualAgeMs = Number.isFinite(frame.visualTime) ? Date.now()-frame.visualTime : undefined
    stats.imageAudioAt = stats.audioBytes
    stats.frameAge = Date.now()-frame.time
  }

  record(eventId, requestId, type, bytes, source) {
    const stats = this.#stats
    if (type === 'input_audio_buffer.append') {
      stats.audioBytes += bytes
      if (source !== 'silence') stats.spokenMs += bytes/32
      if (source !== 'silence' || stats.audioSource === 'none') stats.audioSource = source
    }
    if (type === 'input_image_buffer.append') {
      stats.images++
      stats.lastImageMs = Math.round(stats.audioBytes/32)
      stats.firstImageMs ??= stats.lastImageMs
    }
    const fields = {requestId, request:type.replaceAll('.','_'), ...stats, audioMs:Math.round(stats.audioBytes/32)}
    this.#lastRequest = {...fields, at:performance.now()}
    this.#requests.set(eventId, this.#lastRequest)
    if (this.#requests.size > 48) this.#requests.delete(this.#requests.keys().next().value)
    return fields
  }

  info(error) {
    const matched = this.#requests.get(error?.event_id)
    const request = matched ?? this.#lastRequest
    if (!request) return {}
    const {at,...fields} = request
    return {...fields, matched:!!matched, elapsed:Math.round(performance.now()-at)}
  }
}
