import {lookbackMs} from '../agent/history-window.mjs'
import {ObservationHistory} from './observation-history.mjs'

// A connection rotation can carry a request to inspect a frame. A new
// utterance or a retired owner must not inherit images or retry candidates.
export class TurnEvidence {
  observations = new ObservationHistory()
  constructor() { this.clear() }

  clear() {
    this.observations.clear()
    this.pinned = null
    this.clickPair = null
    this.pendingSpeechView = null
    this.waitClip = null
    this.pendingLookback = null
    this.cleanRead = null
    this.reviewReference = null
    this.lastMiss = null
    this.beforeActionImage = undefined
  }

  pin(frame, revision) {
    const {image,id,foreground,time,frameId,visualGeneration} = frame
    if (!image || image.length > 4*1024*1024) return false
    this.pinned = {image,id,foreground,time:time??Date.now(),frameId,visualGeneration,revision}
    return true
  }

  pinnedFor(frame, revision) {
    const p = this.pinned
    if (!p || p.revision !== revision || p.id !== frame.id ||
        p.foreground !== frame.foreground || p.visualGeneration !== frame.visualGeneration) {
      this.pinned = null
      return
    }
    return p
  }
}

// Retain only a reference across lookups. In particular, never spread raw
// pixels, frame getters, input callbacks or window metadata into a task.
export function frameReference(frame, revision) {
  const {frameId,id,foreground,visualGeneration,scaleFactor,bounds,visualTime,time} = frame
  return {frameId,id,foreground,visualGeneration,scaleFactor,bounds:bounds&&{...bounds},visualTime,time,revision}
}

export function recentComparison(memory, latest, revision) {
  const pair = memory.clickPair
  if (!pair) return
  const age = (latest.visualTime??latest.time)-pair.at
  if (pair.ref.revision===revision && pair.ref.foreground===latest.foreground &&
      pair.ref.id===latest.id && Number.isInteger(pair.ref.visualGeneration) &&
      pair.ref.visualGeneration===latest.visualGeneration && age>=0 && age<=lookbackMs) return pair
  memory.clickPair = null
}
