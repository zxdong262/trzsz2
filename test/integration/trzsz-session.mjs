// Exercise the published entry point against a real trz/tsz process on a PTY.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { open, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from '@electerm/ssh2'
import { TrzszTransfer } from 'trzsz2'
import { SSH_CONFIG, verifyTransferredFile } from './common.mjs'

async function sendFiles (transfer, files, dir) {
  const readers = []
  try {
    for (const [index, { name, size }] of files.entries()) {
      const handle = await open(join(dir, name), 'r')
      readers.push({
        getPathId: () => index,
        getRelPath: () => [name],
        getSize: () => size,
        isDir: () => false,
        closeFile: () => handle.close(),
        async readFile (buffer) {
          const bytes = new Uint8Array(buffer)
          const { bytesRead } = await handle.read(bytes, 0, bytes.length, null)
          return bytes.subarray(0, bytesRead)
        }
      })
    }
  } catch (err) {
    await Promise.all(readers.map(reader => reader.closeFile()))
    throw err
  }
  return await transfer.sendFiles(readers, null)
}

async function receiveFiles (transfer, expected, dir) {
  return await transfer.recvFiles(null, async (_param, name) => {
    assert.ok(expected.some(file => file.name === name), 'unexpected remote filename')
    const handle = await open(join(dir, name), 'wx')
    return {
      getLocalName: () => name,
      getFileName: () => name,
      isDir: () => false,
      writeFile: data => handle.writeFile(data),
      closeFile: () => handle.close(),
      deleteFile: async () => ''
    }
  }, null)
}

async function runCommand (conn, command, direction, binary, files, dir) {
  const channel = await promisify(conn.exec.bind(conn))(command, { pty: true })
  const transfer = new TrzszTransfer(data => channel.write(data))
  const close = once(channel, 'close')
  const marker = '::TRZSZ:TRANSFER:' + (direction === 'upload' ? 'R:' : 'S:')
  let banner = ''
  let started = false
  const ready = new Promise(resolve => {
    channel.on('data', chunk => {
      if (started) {
        transfer.addReceivedData(chunk)
        return
      }
      banner += chunk.toString('latin1')
      const start = banner.indexOf(marker)
      const end = start >= 0 ? banner.indexOf('\n', start) : -1
      if (end < 0) return
      started = true
      if (end + 1 < banner.length) transfer.addReceivedData(banner.slice(end + 1))
      resolve()
    })
  })
  let timer
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${command}`)), 90000)
  })
  let finished = false
  const session = ready.then(async () => {
    await transfer.sendAction(true, false)
    const config = await transfer.recvConfig()
    assert.equal(config.binary === true, binary, 'negotiated transfer mode')
    if (binary && direction === 'upload') assert.ok(config.escape_chars.length > 2, 'extended escaping negotiated')
    const names = direction === 'upload'
      ? await sendFiles(transfer, files, dir)
      : await receiveFiles(transfer, files, dir)
    assert.deepEqual(names, files.map(file => file.name))
    await transfer.clientExit('Success')
    finished = true
  })
  try {
    const peer = close.then(([code, signal]) => {
      assert.equal(code, 0, `peer exit status or signal: ${code ?? signal}; banner: ${banner.slice(-200)}`)
      assert.ok(finished, 'peer closed before the transfer finished')
    })
    await Promise.race([Promise.all([session, peer]), timeout])
  } finally {
    clearTimeout(timer)
    await transfer.stopTransferring()
    channel.close()
    // File opens already in progress must return their handles before cleanup.
    if (started) await session.catch(() => {})
    await transfer.cleanup()
  }
}

export async function withSshConnection (run, options = SSH_CONFIG) {
  const conn = new Client()
  let timer
  const disconnected = new Promise((_resolve, reject) => {
    conn.on('error', reject)
    conn.once('close', () => reject(new Error('SSH connection closed before verification finished')))
    timer = setTimeout(() => reject(new Error('SSH verification timed out')), 115000)
  })
  const session = (async () => {
    const ready = once(conn, 'ready')
    conn.connect(options)
    await ready
    return await run(conn)
  })()
  try {
    return await Promise.race([session, disconnected])
  } finally {
    clearTimeout(timer)
    conn.destroy()
  }
}

export async function verifySession (direction, binary) {
  const id = randomUUID()
  const dir = direction === 'upload' ? 'test' : 'test/integration/downloads'
  const payloadMiB = Number(process.env.TEST_FILE_MIB ?? 5)
  assert.ok(Number.isSafeInteger(payloadMiB) && payloadMiB > 0, 'TEST_FILE_MIB must be a positive integer')
  const files = [
    { name: `${direction}_${id}.bin`, size: payloadMiB * 1024 * 1024 },
    { name: `测试文件_${id}.bin`, size: 65537 },
    { name: `empty_${id}.bin`, size: 0 }
  ]
  return await withSshConnection(async conn => {
    await mkdir(dir, { recursive: true })
    const sftp = await promisify(conn.sftp.bind(conn))()
    try {
      for (const { name, size } of files) {
        const data = randomBytes(size)
        if (direction === 'upload') await writeFile(join(dir, name), data, { flag: 'wx' })
        else await promisify(sftp.writeFile.bind(sftp))(name, data, { flag: 'wx' })
      }
    } finally {
      sftp.end()
    }
    const flags = binary ? ' -b -e' : ''
    const command = direction === 'upload' ? 'trz' + flags : 'tsz' + flags + ' ' + files.map(f => f.name).join(' ')
    const start = performance.now()
    await runCommand(conn, command, direction, binary, files, dir)
    const mib = files.reduce((sum, file) => sum + file.size, 0) / (1024 * 1024)
    console.log(`[TEST] ${direction} ${binary ? 'binary' : 'encoded'}: ${(mib * 1000 / (performance.now() - start)).toFixed(2)} MiB/s`)
    for (const { name, size } of files) {
      await verifyTransferredFile(conn, join(dir, name), name, size)
    }
  })
}
