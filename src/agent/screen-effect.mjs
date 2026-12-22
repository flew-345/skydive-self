// Compare small BGRA thumbnails locally. Never send the thumbnails or retain a frame history.
export function visualSample(image) {
  return image.resize?.({width:160,height:90,quality:'good'}).toBitmap()
}

export function screenEffect(before, after, action) {
  if (before.foreground && after.foreground && before.foreground !== after.foreground) return 'changed'
  if (before.image === after.image) return 'unchanged'
  const a = before.sample, b = after.sample
  if (!a || !b || a.length !== b.length) return 'unknown'
  let count = 0, near = 0
  const x = action?.x * 159 / 1000, y = action?.y * 89 / 1000
  for (let i=0; i<a.length; i+=4) {
    const delta = Math.abs(a[i]-b[i]) + Math.abs(a[i+1]-b[i+1]) + Math.abs(a[i+2]-b[i+2])
    if (delta < 30) continue
    count++
    if (Math.abs((i/4)%160-x) < 12 && Math.abs(Math.floor(i/640)-y) < 9) near++
  }
  // Text and caret edits can affect very few pixels. Ignore isolated remote animation on clicks.
  if (action?.name === 'click') return count >= 50 || near >= 2 ? 'changed' : 'unchanged'
  return count >= 2 ? 'changed' : 'unchanged'
}
