import test from 'node:test'
import { verifySession } from './trzsz-session.mjs'

for (const binary of [false, true]) {
  test(`SSH upload in ${binary ? 'escaped binary' : 'encoded'} mode`, { timeout: 120000 }, async () => {
    await verifySession('upload', binary)
  })
}
