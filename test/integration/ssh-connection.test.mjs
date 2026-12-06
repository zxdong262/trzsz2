import assert from 'node:assert/strict'
import { createConnection } from 'node:net'
import test from 'node:test'
import { SSH_CONFIG } from './common.mjs'
import { withSshConnection } from './trzsz-session.mjs'

test('reports a transport error after SSH authentication and closes the connection', { timeout: 35000 }, async () => {
  const socket = createConnection({ host: SSH_CONFIG.host, port: SSH_CONFIG.port })
  const fault = new Error('Interrupted SSH transport')
  let authenticated = false
  await assert.rejects(withSshConnection(async conn => {
    authenticated = true
    const closed = new Promise(resolve => conn.once('close', resolve))
    socket.destroy(fault)
    await closed
  }, { ...SSH_CONFIG, sock: socket }), fault)
  assert.ok(authenticated)
  assert.ok(socket.destroyed)
})
