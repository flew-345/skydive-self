import fs from 'node:fs'
import path from 'node:path'

const sizes = [16, 24, 32, 48, 64, 128, 256]
const pattern = ['01110', '10000', '10000', '01110', '00001', '00001', '11110']
const bg = [24, 31, 39, 255]
const lime = [116, 237, 182, 255]
const ink = [20, 33, 26, 255]

function roundedRect(x, y, x0, y0, x1, y1, radius) {
  const cx = Math.max(x0 + radius, Math.min(x1 - radius, x))
  const cy = Math.max(y0 + radius, Math.min(y1 - radius, y))
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2
}

function makeImage(size) {
  const headerSize = 40
  const xorSize = size * size * 4
  const maskRow = Math.ceil(size / 32) * 4
  const pixels = Buffer.alloc(headerSize + xorSize + maskRow * size)
  pixels.writeUInt32LE(headerSize, 0)
  pixels.writeInt32LE(size, 4)
  pixels.writeInt32LE(size * 2, 8)
  pixels.writeUInt16LE(1, 12)
  pixels.writeUInt16LE(32, 14)
  pixels.writeUInt32LE(0, 16)
  pixels.writeUInt32LE(xorSize, 20)
  const tile = Math.round(size * 0.14)
  const margin = Math.round(size * 0.12)
  const radius = Math.max(2, Math.round(size * 0.20))
  const cell = size * 0.105
  const letterWidth = cell * 5
  const letterHeight = cell * 7
  const letterX = (size - letterWidth) / 2
  const letterY = (size - letterHeight) / 2
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let color = bg
    const tx = x + 0.5
    const ty = y + 0.5
    if (roundedRect(tx, ty, margin, margin, size - margin, size - margin, radius)) color = lime
    if (tx >= letterX && tx <= letterX + letterWidth && ty >= letterY && ty <= letterY + letterHeight) {
      const col = Math.floor((tx - letterX) / cell)
      const row = Math.floor((ty - letterY) / cell)
      if (pattern[row]?.[col] === '1') color = ink
    }
    const offset = headerSize + ((size - 1 - y) * size + x) * 4
    pixels[offset] = color[2]
    pixels[offset + 1] = color[1]
    pixels[offset + 2] = color[0]
    pixels[offset + 3] = color[3]
  }
  return pixels
}

const images = sizes.map(makeImage)
const header = Buffer.alloc(6 + sizes.length * 16)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = header.length
for (let i = 0; i < sizes.length; i++) {
  const size = sizes[i]
  const entry = 6 + i * 16
  header.writeUInt8(size === 256 ? 0 : size, entry)
  header.writeUInt8(size === 256 ? 0 : size, entry + 1)
  header.writeUInt8(0, entry + 2)
  header.writeUInt8(0, entry + 3)
  header.writeUInt16LE(1, entry + 4)
  header.writeUInt16LE(32, entry + 6)
  header.writeUInt32LE(images[i].length, entry + 8)
  header.writeUInt32LE(offset, entry + 12)
  offset += images[i].length
}
const output = path.resolve('assets/icon.ico')
fs.mkdirSync(path.dirname(output), { recursive: true })
fs.writeFileSync(output, Buffer.concat([header, ...images]))
process.stdout.write(`Wrote ${output}\n`)
