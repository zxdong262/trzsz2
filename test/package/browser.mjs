import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import * as browserModule from 'trzsz2/browser'

const script = readFileSync(new URL('../../dist/browser/trzsz2.js', import.meta.url), 'utf8')
const classic = runInNewContext(script + '\nTrzsz2', { atob, btoa, TextEncoder, TextDecoder })
for (const lib of [browserModule, classic]) {
  assert.equal(typeof lib.TrzszTransfer, 'function')
  assert.deepEqual(Array.from(lib.decodeBuffer(lib.encodeBuffer('abc'))), [97, 98, 99])

  const names = ['notes.txt', '\uFEFFnotes.txt']
  const sender = new lib.TrzszTransfer(data => receiver.addReceivedData(data))
  const receiver = new lib.TrzszTransfer(data => sender.addReceivedData(data))
  const results = await Promise.all([
    sender.sendFiles(names.map((name, index) => ({
      getPathId: () => index,
      getRelPath: () => [name],
      getSize: () => 0,
      isDir: () => false,
      closeFile: () => {}
    })), null),
    receiver.recvFiles(null, async (_param, name) => ({
      getLocalName: () => name,
      getFileName: () => name,
      isDir: () => false,
      closeFile: () => {}
    }), null)
  ])
  for (const result of results) assert.deepEqual(Array.from(result), names)
}
