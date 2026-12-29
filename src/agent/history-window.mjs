// Numeric lookback uses the decision frame. Eviction uses the later capture.
// Leave space for inference + queueing without enlarging the byte/frame caps.
export const lookbackSeconds = 15
export const lookbackMs = lookbackSeconds * 1000
export const archiveMs = lookbackMs + 6000
