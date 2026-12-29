// The payload may have been downsampled twice. Read the actual JPEG frame
// header, not the native capture size, the monitor's DIPs, or a prior crop.
// Electron's generated JPEGs have short headers. Bound work on unknown data.
export function encodedSize(image) {
  if (typeof image !== 'string') return
  const data = Buffer.from(image.slice(0, 4096), 'base64')
  if (data[0] !== 0xff || data[1] !== 0xd8) return
  let i = 2
  while (i + 4 <= data.length && data[i++] === 0xff) {
    while (data[i] === 0xff) i++
    const tag = data[i++]
    if (tag === 0xda || tag === 0xd9 || i + 2 > data.length) return
    const length = data.readUInt16BE(i)
    if (length < 2 || i + length > data.length) return
    if (tag === 0xc0 || tag === 0xc1 || tag === 0xc2) {
      if (length < 11 || length !== 8 + 3 * data[i + 7]) return
      const height = data.readUInt16BE(i + 3)
      const width = data.readUInt16BE(i + 5)
      if (width > 1 && height > 1) return {width, height}
      return
    }
    i += length
  }
}

export function axisGuide({width, height}) {
  return `图像宽${width}、高${height}。横纵均为0到1000。x=像素列/${width - 1}×1000，y=像素行/${height - 1}×1000。`
}

// This is a request-local shallow copy. Clone the shared schema for each
// absolute coordinate and leave relative scroll deltas and percentages alone.
export function describeAxes(properties) {
  for (const key of ['x', 'y', 'toX', 'toY']) {
    if (!properties[key]) continue
    const axis = key === 'x' || key === 'toX' ? '横' : '纵'
    properties[key] = {...properties[key], description: axis + '向千分坐标，0到1000'}
  }
  if (properties.points) {
    properties.points = {...properties.points, description:'各点为当前全屏的 [x,y]，横纵分别用0到1000的千分坐标。'}
  }
}
