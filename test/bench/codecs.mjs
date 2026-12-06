import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { decodeBuffer, encodeBuffer, escapeCharsToCodes, escapeData, getEscapeChars, unescapeData } from 'trzsz2'

const data = new Uint8Array(4 * 1024 * 1024)
let seed = 12345
for (let i = 0; i < data.length; i++) {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
  data[i] = seed >>> 24
}

// Report throughput in unescaped, uncompressed payload bytes for each codec.
function measure (label, run) {
  run()
  const times = []
  for (let i = 0; i < 7; i++) {
    const start = performance.now()
    run()
    times.push(performance.now() - start)
  }
  const median = times.sort((a, b) => a - b)[3]
  console.log(`${label}: ${(data.byteLength / 1024 ** 2 * 1000 / median).toFixed(1)} MiB/s`)
}

console.log(`${process.version} ${process.platform}/${process.arch}, 4 MiB, median of seven runs`)
for (const all of [false, true]) {
  const codes = escapeCharsToCodes(getEscapeChars(all))
  const wire = escapeData(data, codes)
  assert.deepEqual(unescapeData(wire, codes), data)
  measure(`Escape (${codes.length} mappings)`, () => escapeData(data, codes))
  measure(`Unescape (${codes.length} mappings)`, () => unescapeData(wire, codes))
}
const compressed = encodeBuffer(data)
assert.deepEqual(decodeBuffer(compressed), data)
measure('Deflate + base64', () => encodeBuffer(data))
measure('Base64 + inflate', () => decodeBuffer(compressed))
