import test from 'node:test'
import assert from 'node:assert/strict'
import { SpeechGate } from '../src/agent/speech-gate.mjs'

test('keeps listening in silence, includes pre-roll, then separates two utterances', () => {
  const turns = []
  let finishes = 0
  const gate = new SpeechGate({
    begin: () => turns.push([]),
    audio: chunk => turns.at(-1).push(chunk),
    finish: () => finishes++
  })
  const quiet = n => { for (let i=0; i<n; i++) gate.push('quiet',.001) }
  quiet(900)
  gate.push('noise', .09)
  quiet(20)
  assert.equal(turns.length,0)
  for (const label of ['first','second']) {
    gate.push(label,.05)
    gate.push(label,.03)
    quiet(15)
    quiet(1200)
  }
  assert.equal(turns.length,2)
  assert.equal(finishes,2)
  assert.deepEqual(turns[0].slice(4,6),['first','first'])
  assert.deepEqual(turns[1].slice(4,6),['second','second'])
  assert.equal(turns[0].length,21)
  assert.equal(gate.buffer.length,6)
})

test('needs sustained, louder evidence before interrupting a running task', () => {
  let began = 0
  const gate = new SpeechGate({
    begin: () => began++, audio: () => {}, finish: () => {}, busy: () => true,
  })
  for (let i = 0; i < 900; i++) gate.push('quiet', .001)
  for (let i = 0; i < 4; i++) gate.push('loud', .05)
  assert.equal(began, 0)
  for (let i = 0; i < 8; i++) gate.push('quiet', .001)
  for (let i = 0; i < 200; i++) gate.push('quiet', .001)
  gate.push('music', .02)
  gate.push('music', .02)
  assert.equal(began, 0)
  for (let i = 0; i < 5; i++) gate.push('voice', .05)
  assert.equal(began, 1)
})
