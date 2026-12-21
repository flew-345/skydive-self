class SkydivePcm16Processor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / 16000
    this.sourceCounter = 0
    this.accumulator = 0
    this.accumulated = 0
    this.output = []
  }
  process(inputs, outputs) {
    for (const channel of outputs[0] || []) channel.fill(0)
    const input = inputs[0]?.[0]
    if (input) for (let i = 0; i < input.length; i++) {
      this.accumulator += input[i]
      this.accumulated++
      this.sourceCounter++
      if (this.sourceCounter >= this.ratio) {
        this.output.push(this.accumulator / this.accumulated)
        this.sourceCounter -= this.ratio
        this.accumulator = 0
        this.accumulated = 0
        if (this.output.length >= 1600) {
          this.port.postMessage(new Float32Array(this.output))
          this.output.length = 0
        }
      }
    }
    return true
  }
}
registerProcessor('skydive-pcm16-16k', SkydivePcm16Processor)
