import test from 'node:test'
import { verifySession } from './trzsz-session.mjs'

for (const binary of [false, true]) {
  test(`SSH download in ${binary ? 'binary' : 'encoded'} mode`, { timeout: 120000 }, async () => {
    await verifySession('download', binary)
  })
}
