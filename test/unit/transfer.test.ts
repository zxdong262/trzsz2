/**
 * trzsz2: https://github.com/trzsz/trzsz2
 * Copyright(c) 2024 trzsz2 contributors
 * @license MIT
 */

import { describe, test, expect, beforeEach, onTestFinished, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { Md5 } from 'ts-md5'
import { mkdir, mkdtemp, open, opendir, readFile, rename, rm, rmdir, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TrzszTransfer } from '../../src/lib/transfer'
import { TrzszBuffer } from '../../src/lib/buffer'
import { TrzszError, strToUtf8, encodeBuffer, decodeBuffer, type TrzszFileWriter } from '../../src/lib/comm'

describe('TrzszTransfer', () => {
  let output: Array<string | Uint8Array>
  let writer: (data: string | Uint8Array) => void

  beforeEach(() => {
    output = []
    writer = (data: string | Uint8Array) => output.push(data)
  })

  describe('constructor', () => {
    test('should create transfer instance', () => {
      const transfer = new TrzszTransfer(writer)
      expect(transfer).toBeDefined()
    })

    test('should create transfer instance with Windows shell', () => {
      const transfer = new TrzszTransfer(writer, true)
      expect(transfer).toBeDefined()
    })
  })

  describe('cleanup', () => {
    test('should cleanup without error', async () => {
      const transfer = new TrzszTransfer(writer)
      await expect(transfer.cleanup()).resolves.toBeUndefined()
    })

    test('awaits child aborts before removing staged parent directories', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'trzsz-tree-abort-'))
      onTestFinished(async () => { await rm(dir, { recursive: true }) })
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ directory: true }, [], 0, 0)
      const frames = ['#NUM:2', ...['root', 'child'].map(name => '#NAME:' + encodeBuffer(name)), '#fail:' + encodeBuffer('Interrupted')]
      transfer.addReceivedData(frames.join('\n') + '\n')
      const root = join(dir, 'root')
      const completed: string[] = []
      const receiving = transfer.recvFiles(null, async (_param, name) => {
        const directory = name === 'root'
        const path = directory ? root : join(root, name)
        if (directory) await mkdir(path)
        else await writeFile(path, 'partial')
        return {
          getFileName: () => name,
          getLocalName: () => 'root',
          isDir: () => directory,
          closeFile: vi.fn(),
          abortFile: async () => {
            if (directory) await rmdir(path)
            else await rm(path)
            completed.push(name)
          },
          writeFile: vi.fn(),
          deleteFile: vi.fn()
        }
      }, null)
      await expect(receiving).rejects.toThrow('Interrupted')
      await Promise.all([transfer.cleanup(), transfer.cleanup()])
      expect(completed).toEqual(['child', 'root'])
      await expect(stat(root)).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })

  describe('addReceivedData', () => {
    test('should add string data', () => {
      const transfer = new TrzszTransfer(writer)
      transfer.addReceivedData('test data')
      // Should not throw
    })

    test('should add Uint8Array data', () => {
      const transfer = new TrzszTransfer(writer)
      transfer.addReceivedData(new Uint8Array([1, 2, 3]))
      // Should not throw
    })

    test('should add ArrayBuffer data', () => {
      const transfer = new TrzszTransfer(writer)
      transfer.addReceivedData(new ArrayBuffer(10))
      // Should not throw
    })

    test('should add Blob data', () => {
      const transfer = new TrzszTransfer(writer)
      transfer.addReceivedData(new Blob(['test']))
      // Should not throw
    })
  })

  describe('stopTransferring', () => {
    test('closes a writer returned after cancellation and cleanup', async () => {
      const transfer = new TrzszTransfer(writer)
      let finishOpen!: (file: TrzszFileWriter) => void
      const opening = new Promise<TrzszFileWriter>(resolve => { finishOpen = resolve })
      let started!: () => void
      const openStarted = new Promise<void>(resolve => { started = resolve })
      transfer.addReceivedData(`#NUM:1\n#NAME:${encodeBuffer('x')}\n`)
      const receiving = transfer.recvFiles(null, async () => {
        started()
        return await opening
      }, null)
      await openStarted
      await transfer.stopTransferring()
      await transfer.cleanup()
      const closeFile = vi.fn()
      finishOpen({
        getFileName: () => 'x',
        getLocalName: () => 'x',
        isDir: () => false,
        writeFile: vi.fn(),
        closeFile,
        deleteFile: vi.fn()
      })
      await expect(receiving).rejects.toThrow('Stopped')
      await transfer.cleanup()
      expect(closeFile).toHaveBeenCalledOnce()
      expect(output).toEqual(['#SUCC:1\n'])
    })

    test.each([false, true])('does not send data after an outstanding file read is stopped (binary %s)', async binary => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ binary }, [], 0, 0)
      let resume!: (data: Uint8Array) => void
      const pending = new Promise<Uint8Array>(resolve => { resume = resolve })
      let started!: () => void
      const reading = new Promise<void>(resolve => { started = resolve })
      const file = {
        getPathId: () => 0,
        getRelPath: () => ['x'],
        getSize: () => 1,
        isDir: () => false,
        readFile: async () => { started(); return await pending },
        closeFile: vi.fn()
      }
      transfer.addReceivedData(`#SUCC:1\n#SUCC:${encodeBuffer('x')}\n#SUCC:1\n`)
      const sending = transfer.sendFiles([file], null)
      await reading
      await transfer.stopTransferring()
      const count = output.length
      resume(Uint8Array.of(65))
      await expect(sending).rejects.toThrow('Stopped')
      expect(output).toHaveLength(count)
      await transfer.cleanup()
    })

    test('does not acknowledge an outstanding write after stopping', async () => {
      const transfer = new TrzszTransfer(writer)
      let resume!: () => void
      const pending = new Promise<void>(resolve => { resume = resolve })
      let started!: () => void
      const writing = new Promise<void>(resolve => { started = resolve })
      const file = {
        getFileName: () => 'x',
        getLocalName: () => 'x',
        isDir: () => false,
        writeFile: async () => { started(); await pending },
        closeFile: vi.fn(),
        deleteFile: vi.fn()
      }
      transfer.addReceivedData(`#NUM:1\n#NAME:${encodeBuffer('x')}\n#SIZE:1\n#DATA:${encodeBuffer('A')}\n`)
      const receiving = transfer.recvFiles(null, async () => file, null)
      await writing
      await transfer.stopTransferring()
      const count = output.length
      resume()
      await expect(receiving).rejects.toThrow('Stopped')
      expect(output).toHaveLength(count)
      await transfer.cleanup()
    })

    test('should stop transferring', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.stopTransferring()
      // Should not throw
    })
  })

  test('acknowledges a written chunk before hashing it', async () => {
    const firstChunkAck = vi.fn()
    const transfer = new TrzszTransfer(frame => {
      if (frame === '#SUCC:2\n') firstChunkAck()
    })
    const append = vi.spyOn(Md5.prototype, 'appendByteArray')
    onTestFinished(() => { append.mockRestore() })
    let startWrite!: () => void
    let finishWrite!: () => void
    const writing = new Promise<void>(resolve => { startWrite = resolve })
    const written = new Promise<void>(resolve => { finishWrite = resolve })
    const file = {
      getFileName: () => 'x',
      getLocalName: () => 'x',
      isDir: () => false,
      writeFile: vi.fn(async () => {}).mockImplementationOnce(async () => {
        startWrite()
        await written
      }),
      closeFile: vi.fn(),
      deleteFile: vi.fn()
    }
    const digest = createHash('md5').update('abc').digest()
    const frames = ['#NUM:1', '#NAME:' + encodeBuffer('x'), '#SIZE:3', '#DATA:2', 'ab#DATA:1', 'c#MD5:' + encodeBuffer(digest)]
    await transfer.sendConfig({ binary: true }, [], 0, 0)
    transfer.addReceivedData(frames.join('\n') + '\n')
    const receiving = transfer.recvFiles(null, async () => file, null)
    await writing
    try {
      expect(firstChunkAck).not.toHaveBeenCalled()
    } finally {
      finishWrite()
      await receiving
    }
    expect(firstChunkAck).toHaveBeenCalledOnce()
    expect(firstChunkAck).toHaveBeenCalledBefore(append)
  })

  test('releases the data timeout after both success and protocol errors', async () => {
    vi.useFakeTimers()
    try {
      for (const frame of [`#DATA:${encodeBuffer('x')}\n`, 'invalid\n']) {
        const transfer = new TrzszTransfer(writer)
        transfer.addReceivedData(`#NUM:1\n#NAME:${encodeBuffer('x')}\n#SIZE:1\n${frame}`)
        // An invalid checksum ends the successful DATA case after the chunk.
        transfer.addReceivedData(`#MD5:${encodeBuffer('wrong')}\n`)
        const file = {
          getFileName: () => 'x',
          getLocalName: () => 'x',
          isDir: () => false,
          writeFile: async () => {},
          closeFile: () => {},
          deleteFile: async () => 'x'
        }
        await expect(transfer.recvFiles(null, async () => file, null)).rejects.toThrow()
        expect(vi.getTimerCount()).toBe(0)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  test.each(['-1', '', '1.2', 'NaN', '9007199254740992'])('rejects invalid file count %j before acknowledging it', async value => {
    const transfer = new TrzszTransfer(writer)
    transfer.addReceivedData(`#NUM:${value}\n`)
    await expect(transfer.recvFiles(null, vi.fn(), null)).rejects.toThrow('Invalid NUM')
    expect(output).toEqual([])
  })

  test.each([false, true])('validates chunk lengths before writing or acknowledging (binary %s)', async binary => {
    for (const data of ['', 'ab']) {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ binary }, [], 0, 0)
      const frame = binary ? `#DATA:${data.length}\n${data}` : `#DATA:${encodeBuffer(data)}\n`
      transfer.addReceivedData(`#NUM:1\n#NAME:${encodeBuffer('x')}\n#SIZE:1\n${frame}`)
      const file = {
        getFileName: () => 'x',
        getLocalName: () => 'x',
        isDir: () => false,
        writeFile: vi.fn(),
        closeFile: vi.fn(),
        deleteFile: vi.fn()
      }
      await expect(transfer.recvFiles(null, async () => file, null)).rejects.toThrow(/chunk/i)
      expect(file.writeFile).not.toHaveBeenCalled()
      expect(output[output.length - 1]).toBe('#SUCC:1\n')
      await transfer.cleanup()
      await transfer.cleanup()
      expect(file.closeFile).toHaveBeenCalledTimes(1)
    }
  })

  test.each([0, 2])('rejects a local read of %i bytes for a one-byte file', async count => {
    const transfer = new TrzszTransfer(writer)
    const file = {
      getPathId: () => 0,
      getRelPath: () => ['x'],
      getSize: () => 1,
      isDir: () => false,
      readFile: async () => new Uint8Array(count),
      closeFile: vi.fn()
    }
    transfer.addReceivedData(`#SUCC:1\n#SUCC:${encodeBuffer('x')}\n#SUCC:1\n`)
    await expect(transfer.sendFiles([file], null)).rejects.toThrow('advertised size')
    expect(output[output.length - 1]).toBe('#SIZE:1\n')
    await transfer.cleanup()
    expect(file.closeFile).toHaveBeenCalledOnce()
  })

  test('rejects directory readers before announcing a flat-file transfer', async () => {
    const transfer = new TrzszTransfer(writer)
    const dir = {
      getPathId: () => 0,
      getRelPath: () => ['folder'],
      getSize: () => 0,
      isDir: () => true,
      readFile: vi.fn(),
      closeFile: vi.fn()
    }
    await expect(transfer.sendFiles([dir], null)).rejects.toThrow('Directory transfer was not negotiated')
    expect(output).toEqual([])
    await transfer.cleanup()
    expect(dir.closeFile).toHaveBeenCalledOnce()
  })

  test('honors a negotiated chunk size below one KiB', async () => {
    const sender = new TrzszTransfer(data => receiver.addReceivedData(data))
    const receiver = new TrzszTransfer(data => sender.addReceivedData(data))
    await sender.sendConfig({ bufsize: 3 }, [], 0, 0)
    await receiver.recvConfig()
    let remaining = 7
    const reader = {
      getPathId: () => 0,
      getRelPath: () => ['x'],
      getSize: () => 7,
      isDir: () => false,
      readFile: async (buf: ArrayBuffer) => {
        const bytes = new Uint8Array(buf, 0, Math.min(remaining, buf.byteLength))
        remaining -= bytes.length
        return bytes
      },
      closeFile: vi.fn()
    }
    const chunks: number[] = []
    await Promise.all([
      sender.sendFiles([reader], null),
      receiver.recvFiles(null, async () => ({
        getFileName: () => 'x',
        getLocalName: () => 'x',
        isDir: () => false,
        writeFile: async bytes => { chunks.push(bytes.length) },
        closeFile: vi.fn(),
        deleteFile: vi.fn()
      }), null)
    ])
    expect(chunks).toEqual([3, 3, 1])
  })

  test.each([false, true])('allows transport and file writers to transfer chunk ownership (binary %s)', async binary => {
    const sender = new TrzszTransfer(frame => {
      receiver.addReceivedData(typeof frame === 'string' ? frame : structuredClone(frame, { transfer: [frame.buffer] }))
    })
    const receiver = new TrzszTransfer(frame => sender.addReceivedData(frame))
    await sender.sendConfig({ binary, bufsize: 3 }, [], 0, 0)
    await receiver.recvConfig()
    const source = Uint8Array.of(1, 2, 3, 4, 5, 6, 7)
    let offset = 0
    const reader = {
      getPathId: () => 0,
      getRelPath: () => ['x'],
      getSize: () => source.length,
      isDir: () => false,
      readFile: async (buffer: ArrayBuffer) => {
        const chunk = new Uint8Array(buffer, 0, Math.min(source.length - offset, buffer.byteLength))
        chunk.set(source.subarray(offset, offset + chunk.length))
        offset += chunk.length
        return chunk
      },
      closeFile: vi.fn()
    }
    const received: number[] = []
    await Promise.all([
      sender.sendFiles([reader], null),
      receiver.recvFiles(null, async () => ({
        getFileName: () => 'x',
        getLocalName: () => 'x',
        isDir: () => false,
        writeFile: async chunk => { received.push(...structuredClone(chunk, { transfer: [chunk.buffer] })) },
        closeFile: vi.fn(),
        deleteFile: vi.fn()
      }), null)
    ])
    expect(received).toEqual([...source])
  })

  test('timing out a partial binary frame stops the transfer and releases the reader', async () => {
    vi.useFakeTimers()
    try {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ binary: true, timeout: 1 }, [], 0, 0)
      const file = {
        getFileName: () => 'x',
        getLocalName: () => 'x',
        isDir: () => false,
        writeFile: vi.fn(),
        closeFile: vi.fn(),
        deleteFile: vi.fn()
      }
      transfer.addReceivedData(`#NUM:1\n#NAME:${encodeBuffer('x')}\n#SIZE:4\n#DATA:4\nab`)
      const failure = expect(transfer.recvFiles(null, async () => file, null)).rejects.toThrow('Receive data timeout')
      await vi.advanceTimersByTimeAsync(1000)
      await failure
      transfer.addReceivedData('cd')
      await expect(transfer.recvConfig()).rejects.toThrow('Stopped')
      expect(file.writeFile).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      await transfer.cleanup()
    } finally {
      vi.useRealTimers()
    }
  })

  test.each([1234567890, -1234.56])('preserves directory paths, root names, mtime %s and close counts', async mtime => {
    const sender = new TrzszTransfer(data => receiver.addReceivedData(data))
    const receiver = new TrzszTransfer(data => sender.addReceivedData(data))
    await sender.sendConfig({ binary: true, directory: true, mtime: true }, [], 0, 0)
    await receiver.recvConfig()
    const names: string[][] = []
    const dir = await mkdtemp(join(tmpdir(), 'trzsz-mtime-'))
    const path = join(dir, 'file')
    const handle = await open(path, 'wx')
    const directoryHandle = await opendir(dir)
    const closeDirectory = vi.fn(async () => { await directoryHandle.close() })
    onTestFinished(async () => {
      if (closeDirectory.mock.calls.length === 0) await directoryHandle.close()
      await handle.close()
      await rm(dir, { recursive: true })
    })
    const setMtime = vi.fn(async (ms: number) => { await handle.utimes(new Date(ms), new Date(ms)) })
    const received: Uint8Array[] = []
    const closeFile = vi.fn(async () => { await handle.close() })
    const progress = {
      onNum: vi.fn(),
      onName: vi.fn(),
      onSize: vi.fn(),
      onStep: vi.fn(),
      onDone: vi.fn(() => {
        expect(closeFile).toHaveBeenCalledOnce()
        expect(setMtime).toHaveBeenCalledOnce()
      })
    }
    const directory = {
      getPathId: () => 1,
      getRelPath: () => ['root'],
      getSize: () => 0,
      isDir: () => true,
      readFile: vi.fn(),
      closeFile: vi.fn()
    }
    const file = {
      ...directory,
      getRelPath: () => ['root', '目录', 'file'],
      getSize: () => 3,
      getMtime: () => {
        expect(file.closeFile).not.toHaveBeenCalled()
        return mtime
      },
      isDir: () => false,
      readFile: async () => Uint8Array.of(0, 3, 255),
      closeFile: vi.fn()
    }
    const [sent, saved] = await Promise.all([
      sender.sendFiles([directory, file], progress),
      receiver.recvFiles(null, async (_param, name) => {
        const info = JSON.parse(name)
        expect(closeDirectory).not.toHaveBeenCalled()
        names.push(info.path_name)
        return {
          getLocalName: () => 'root',
          getFileName: () => info.path_name.join('/'),
          isDir: () => info.is_dir,
          writeFile: async bytes => { await handle.writeFile(bytes); received.push(bytes) },
          deleteFile: vi.fn(),
          closeFile: info.is_dir === true ? closeDirectory : closeFile,
          setMtimeBeforeClose: setMtime
        }
      }, progress)
    ])
    expect(sent).toEqual(['root'])
    expect(saved).toEqual(['root'])
    expect(names).toEqual([directory.getRelPath(), file.getRelPath()])
    expect(received).toEqual([Uint8Array.of(0, 3, 255)])
    expect(setMtime).toHaveBeenCalledWith(Math.trunc(mtime))
    expect((await stat(path)).mtimeMs).toBeCloseTo(Math.trunc(mtime), 0)
    expect(progress.onDone).toHaveBeenCalledTimes(2)
    expect(directory.closeFile).toHaveBeenCalledOnce()
    expect(closeDirectory).toHaveBeenCalledOnce()
    await expect(directoryHandle.read()).rejects.toMatchObject({ code: 'ERR_DIR_CLOSED' })
    await sender.cleanup()
    await receiver.cleanup()
    expect(file.closeFile).toHaveBeenCalledOnce()
    expect(closeFile).toHaveBeenCalledOnce()
    expect(closeDirectory).toHaveBeenCalledOnce()
  })

  test.each([false, true])('acknowledges fractional timestamps from an older sender (Windows %s)', async windows => {
    const transfer = new TrzszTransfer(writer, windows)
    await transfer.sendConfig({ mtime: true }, [], 0, 0)
    const digest = Uint8Array.from(Buffer.from('d41d8cd98f00b204e9800998ecf8427e', 'hex'))
    const timestamp = '1731176281538.125'
    const frames = ['#NUM:1', '#NAME:' + encodeBuffer('x'), '#SIZE:0', '#MD5:' + encodeBuffer(digest), '#MTIME:' + timestamp]
    const newline = windows ? '!\n' : '\r\n'
    transfer.addReceivedData(frames.join(newline) + newline)
    const setMtime = vi.fn()
    await transfer.recvFiles(null, async () => ({
      getFileName: () => 'x',
      getLocalName: () => 'x',
      isDir: () => false,
      writeFile: vi.fn(),
      closeFile: vi.fn(),
      setMtime,
      deleteFile: vi.fn()
    }), null)
    expect(setMtime).toHaveBeenCalledWith(Number(timestamp))
    expect(output.at(-1)).toBe('#SUCC:' + timestamp + '\n')
  })

  test('publishes a staged file before setting mtime on the final path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'trzsz-publish-'))
    onTestFinished(async () => { await rm(dir, { recursive: true }) })
    const staged = join(dir, 'staged')
    const final = join(dir, 'final')
    const handle = await open(staged, 'wx')
    onTestFinished(async () => { await handle.close() })
    const transfer = new TrzszTransfer(writer)
    const timestamp = 1650000000000
    await transfer.sendConfig({ mtime: true }, [], 0, 0)
    const digest = Uint8Array.from(Buffer.from('d41d8cd98f00b204e9800998ecf8427e', 'hex'))
    transfer.addReceivedData(`#NUM:1\n#NAME:${encodeBuffer('final')}\n#SIZE:0\n#MD5:${encodeBuffer(digest)}\n#MTIME:${timestamp}\n`)
    await transfer.recvFiles(null, async () => ({
      getFileName: () => 'final',
      getLocalName: () => 'final',
      isDir: () => false,
      writeFile: vi.fn(),
      closeFile: async () => {
        await handle.close()
        await rename(staged, final)
      },
      setMtime: async time => { await utimes(final, new Date(time), new Date(time)) },
      deleteFile: vi.fn()
    }), null)
    expect((await stat(final)).mtimeMs).toBe(timestamp)
    expect(output.at(-1)).toBe(`#SUCC:${timestamp}\n`)
  })

  test('a checksum failure discards staged bytes and preserves the existing destination', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'trzsz-abort-'))
    onTestFinished(async () => { await rm(dir, { recursive: true }) })
    const staged = join(dir, 'staged')
    const final = join(dir, 'final')
    await writeFile(final, 'original')
    const handle = await open(staged, 'wx')
    onTestFinished(async () => { await handle.close() })
    const transfer = new TrzszTransfer(writer)
    transfer.addReceivedData(`#NUM:1\n#NAME:${encodeBuffer('final')}\n#SIZE:1\n#DATA:${encodeBuffer('x')}\n#MD5:${encodeBuffer('wrong')}\n`)
    const closeFile = vi.fn(async () => { await handle.close(); await rename(staged, final) })
    const abortFile = vi.fn(async () => { await handle.close(); await rm(staged) })
    await expect(transfer.recvFiles(null, async () => ({
      getFileName: () => 'final',
      getLocalName: () => 'final',
      isDir: () => false,
      writeFile: async data => { await handle.writeFile(data) },
      closeFile,
      abortFile,
      deleteFile: vi.fn()
    }), null)).rejects.toThrow('Check MD5 failed')
    await transfer.cleanup()
    expect(abortFile).toHaveBeenCalledOnce()
    expect(closeFile).not.toHaveBeenCalled()
    expect(await readFile(final, 'utf8')).toBe('original')
    await expect(stat(staged)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  describe('sendAction', () => {
    test('advertises the file adapter directory capability', async () => {
      const receiver = new TrzszTransfer(writer)
      const sender = new TrzszTransfer(data => receiver.addReceivedData(data))
      await sender.sendAction(true, false)
      expect((await receiver.recvAction()).support_dir).toBe(true)
      await sender.sendAction(true, false, false)
      expect((await receiver.recvAction()).support_dir).toBe(false)
    })

    test('should send action', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendAction(false, false)
      expect(output.length).toBe(1)
      expect(output[0]).toContain('#ACT:')
    })

    test('should send action with confirm', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendAction(true, false)
      expect(output.length).toBe(1)
      const data = output[0] as string
      const encoded = data.substring('#ACT:'.length).replace('\n', '')
      const decoded = JSON.parse(new TextDecoder().decode(decodeBuffer(encoded)))
      expect(decoded.confirm).toBe(true)
    })

    test('should send action with remote Windows', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendAction(false, true)
      expect(output.length).toBe(1)
      const data = output[0] as string
      const encoded = data.substring('#ACT:'.length).replace('!\n', '')
      const decoded = JSON.parse(new TextDecoder().decode(decodeBuffer(encoded)))
      expect(decoded.binary).toBe(false)
    })
  })

  describe('recvAction', () => {
    test('should receive action', async () => {
      const transfer = new TrzszTransfer(writer)
      const actionJson = JSON.stringify({ lang: 'py', version: '1.0.0' })
      transfer.addReceivedData(`#ACT:${encodeBuffer(actionJson)}\n`)
      const action = await transfer.recvAction()
      expect(action.lang).toBe('py')
      expect(action.version).toBe('1.0.0')
    })

    test('should receive action with newline', async () => {
      const transfer = new TrzszTransfer(writer)
      const actionJson = JSON.stringify({ lang: 'py', newline: '!\n' })
      transfer.addReceivedData(`#ACT:${encodeBuffer(actionJson)}\n`)
      const action = await transfer.recvAction()
      expect(action.newline).toBe('!\n')
    })
  })

  describe('sendConfig', () => {
    test('should send config', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({}, [], 0, 0)
      expect(output.length).toBe(1)
      expect(output[0]).toContain('#CFG:')
    })

    test('should send config with quiet', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ quiet: true }, [], 0, 0)
      const data = output[0] as string
      const encoded = data.substring('#CFG:'.length).replace('\n', '')
      const decoded = JSON.parse(new TextDecoder().decode(decodeBuffer(encoded)))
      expect(decoded.quiet).toBe(true)
    })

    test('should send config with binary', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ binary: true }, [['\xee', '\xee\xee']], 0, 0)
      const data = output[0] as string
      const encoded = data.substring('#CFG:'.length).replace('\n', '')
      const decoded = JSON.parse(new TextDecoder().decode(decodeBuffer(encoded)))
      expect(decoded.binary).toBe(true)
      expect(decoded.escape_chars).toBeDefined()
    })

    test('should send config with directory', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ directory: true }, [], 0, 0)
      const data = output[0] as string
      const encoded = data.substring('#CFG:'.length).replace('\n', '')
      const decoded = JSON.parse(new TextDecoder().decode(decodeBuffer(encoded)))
      expect(decoded.directory).toBe(true)
    })

    test('should send config with bufsize', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ bufsize: 10240 }, [], 0, 0)
      const data = output[0] as string
      const encoded = data.substring('#CFG:'.length).replace('\n', '')
      const decoded = JSON.parse(new TextDecoder().decode(decodeBuffer(encoded)))
      expect(decoded.bufsize).toBe(10240)
    })

    test('should send config with timeout', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ timeout: 60 }, [], 0, 0)
      const data = output[0] as string
      const encoded = data.substring('#CFG:'.length).replace('\n', '')
      const decoded = JSON.parse(new TextDecoder().decode(decodeBuffer(encoded)))
      expect(decoded.timeout).toBe(60)
    })

    test('should send config with overwrite', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ overwrite: true }, [], 0, 0)
      const data = output[0] as string
      const encoded = data.substring('#CFG:'.length).replace('\n', '')
      const decoded = JSON.parse(new TextDecoder().decode(decodeBuffer(encoded)))
      expect(decoded.overwrite).toBe(true)
    })
  })

  describe('recvConfig', () => {
    test('stopping between terminal lines cancels a pending continuation', async () => {
      const transfer = new TrzszTransfer(writer)
      const read = vi.spyOn(TrzszBuffer.prototype, 'readLine').mockImplementationOnce(async () => {
        await transfer.stopTransferring()
        return 'junk\r'
      })
      try {
        await expect(transfer.recvConfig()).rejects.toThrow('Stopped')
        expect(read).toHaveBeenCalledOnce()
      } finally {
        read.mockRestore()
      }
    })

    test('reads split tmux handshake frames and complete CRLF frames', async () => {
      const encoded = encodeBuffer('{"tmux_output_junk":true}')
      const wrapped = new TrzszTransfer(writer)
      wrapped.addReceivedData('terminal\r\n#CFG:' + encoded.slice(0, 4) + '\r\n' + encoded.slice(4) + '\n')
      expect((await wrapped.recvConfig()).tmux_output_junk).toBe(true)

      const crlf = new TrzszTransfer(writer)
      crlf.addReceivedData('#CFG:' + encoded + '\r\n#NUM:0\r\n')
      expect((await crlf.recvConfig()).tmux_output_junk).toBe(true)
      await expect(crlf.recvFiles(null, vi.fn(), null)).resolves.toEqual([])
      const direct = new TrzszTransfer(writer)
      direct.addReceivedData('#NUM:0\r\n')
      await expect(direct.recvFiles(null, vi.fn(), null)).resolves.toEqual([])
    })

    test('reads the last base64 padding character after a tmux wrap', async () => {
      const encoded = encodeBuffer('{"tmux_output_junk":true,"tmux_pane_width":10}')
      expect(encoded.endsWith('=')).toBe(true)
      const transfer = new TrzszTransfer(writer)
      transfer.addReceivedData('#CFG:' + encoded.slice(0, -1) + '\r\n=\n#NUM:0\n')
      expect((await transfer.recvConfig()).tmux_pane_width).toBe(10)
      await expect(transfer.recvFiles(null, vi.fn(), null)).resolves.toEqual([])
    })

    test.each(['\n', '\r\n'])('reads a wrapped handshake at every interior byte on %j transport', async newline => {
      const config = { tmux_output_junk: true, tmux_pane_width: 27 }
      const frame = '#CFG:' + encodeBuffer(JSON.stringify(config))
      for (let split = 1; split < frame.length; split++) {
        const transfer = new TrzszTransfer(writer)
        transfer.addReceivedData(frame.slice(0, split) + '\r' + newline)
        transfer.addReceivedData(frame.slice(split) + newline + '#NUM:0' + newline)
        expect(await transfer.recvConfig()).toEqual(config)
        await expect(transfer.recvFiles(null, vi.fn(), null)).resolves.toEqual([])
      }
    })
    test('should receive config', async () => {
      const transfer = new TrzszTransfer(writer)
      const configJson = JSON.stringify({ lang: 'js', binary: true })
      transfer.addReceivedData(`#CFG:${encodeBuffer(configJson)}\n`)
      const config = await transfer.recvConfig()
      expect(config.lang).toBe('js')
      expect(config.binary).toBe(true)
    })
  })

  describe('clientExit', () => {
    test('should send client exit', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.clientExit('test exit')
      expect(output.length).toBe(1)
      expect(output[0]).toContain('#EXIT:')
    })
  })

  describe('recvExit', () => {
    test('should receive exit', async () => {
      const transfer = new TrzszTransfer(writer)
      transfer.addReceivedData(`#EXIT:${encodeBuffer('test exit')}\n`)
      const msg = await transfer.recvExit()
      expect(msg).toBe('test exit')
    })
  })

  describe('clientError', () => {
    test('should handle TrzszError with remote exit', async () => {
      const transfer = new TrzszTransfer(writer)
      const err = new TrzszError(encodeBuffer('Stopped'), 'EXIT')
      await transfer.clientError(err)
      // Should not send anything for remote exit
      expect(output.length).toBe(0)
    })

    test('should handle TrzszError with remote fail', async () => {
      const transfer = new TrzszTransfer(writer)
      const err = new TrzszError(encodeBuffer('fail message'), 'fail')
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      await transfer.clientError(err)
      // Should not send anything for remote fail
      expect(output.length).toBe(0)
      logSpy.mockRestore()
    })

    test('should handle generic error', async () => {
      const transfer = new TrzszTransfer(writer)
      const err = new Error('test error')
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      await transfer.clientError(err)
      expect(output.length).toBe(1)
      expect(output[0]).toContain('#FAIL:')
      logSpy.mockRestore()
    })
  })

  describe('serverError', () => {
    test('waits for cleanup to finish closing the handle before rollback', async () => {
      vi.useFakeTimers()
      try {
        const transfer = new TrzszTransfer(writer)
        let release!: () => void
        const closing = new Promise<void>(resolve => { release = resolve })
        const closeFile = vi.fn(async () => { await closing })
        const deleteFile = vi.fn(async () => 'partial')
        transfer.addReceivedData(`#NUM:1\n#NAME:${encodeBuffer('partial')}\n#fail:${encodeBuffer('Stopped and deleted')}\n`)
        await expect(transfer.recvFiles(null, async () => ({
          getLocalName: () => 'partial',
          getFileName: () => 'partial',
          isDir: () => false,
          writeFile: vi.fn(),
          closeFile,
          deleteFile
        }), null)).rejects.toThrow('Stopped and deleted')
        const cleanup = transfer.cleanup()
        const rollback = transfer.serverError(new TrzszError(encodeBuffer('Stopped and deleted'), 'fail'))
        await vi.advanceTimersByTimeAsync(200)
        expect(closeFile).toHaveBeenCalledOnce()
        expect(deleteFile).not.toHaveBeenCalled()
        release()
        await Promise.all([cleanup, rollback])
        expect(deleteFile).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    test('deletes children first and retries only entries that could not be removed', async () => {
      const dir = await mkdtemp(join(tmpdir(), 'trzsz-rollback-'))
      onTestFinished(async () => { await rm(dir, { recursive: true }) })
      const transfer = new TrzszTransfer(writer)
      const exit = vi.spyOn(transfer, 'serverExit')
      const names = ['root', 'root/child', 'root/sibling']
      const deleted: string[] = []
      const failure = new TrzszError(encodeBuffer('Stopped and deleted'), 'fail')
      await transfer.sendConfig({ directory: true }, [], 0, 0)
      const nameFrames = names.map(name => '#NAME:' + encodeBuffer(JSON.stringify({ path_name: name.split('/'), is_dir: true })))
      transfer.addReceivedData(['#NUM:4', ...nameFrames, '#fail:' + encodeBuffer('Stopped and deleted')].join('\n') + '\n')
      const receiving = transfer.recvFiles(null, async (_param, name) => {
        const relPath: string = JSON.parse(name).path_name.join('/')
        const path = join(dir, relPath)
        await mkdir(path)
        const handle = await opendir(path)
        return {
          getFileName: () => relPath,
          getLocalName: () => 'root',
          isDir: () => true,
          closeFile: async () => { await handle.close() },
          writeFile: vi.fn(),
          deleteFile: async () => {
            await rmdir(path)
            deleted.push(relPath)
            return relPath
          }
        }
      }, null)
      await expect(receiving).rejects.toThrow('Stopped and deleted')
      const unrelated = join(dir, 'root', 'child', 'keep')
      await writeFile(unrelated, 'existing contents')
      await transfer.serverError(failure)
      expect(deleted).toEqual(['root/sibling'])
      expect(exit).toHaveBeenCalledWith(expect.stringContaining('Failed to delete root/child'))
      await rm(unrelated)
      await transfer.serverError(failure)
      expect(deleted).toEqual(['root/sibling', 'root/child', 'root'])
      await expect(stat(join(dir, 'root'))).rejects.toMatchObject({ code: 'ENOENT' })
    })
    test('should handle TrzszError with stop and delete', async () => {
      const transfer = new TrzszTransfer(writer)
      const err = new TrzszError(encodeBuffer('Stopped and deleted'), 'fail')
      await transfer.serverError(err)
      // Should handle stop and delete
    })

    test('should handle TrzszError with remote exit', async () => {
      const transfer = new TrzszTransfer(writer)
      const err = new TrzszError(encodeBuffer('exit'), 'EXIT')
      await transfer.serverError(err)
      // Should handle remote exit
    })

    test('should handle generic error', async () => {
      const transfer = new TrzszTransfer(writer)
      const err = new Error('server error')
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
      await transfer.serverError(err)
      expect(output.length).toBeGreaterThan(0)
      logSpy.mockRestore()
    })
  })

  describe('serverExit', () => {
    test('should not throw', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.serverExit('test exit')
      // Base implementation does nothing
    })
  })

  describe('Windows shell mode', () => {
    test('should handle Windows shell mode', async () => {
      const transfer = new TrzszTransfer(writer, true)
      const actionJson = JSON.stringify({ lang: 'py' })
      transfer.addReceivedData(`#ACT:${encodeBuffer(actionJson)}!\n`)
      const action = await transfer.recvAction()
      expect(action.lang).toBe('py')
    })
  })

  describe('Chinese character support', () => {
    test('should send string with Chinese characters', async () => {
      const transfer = new TrzszTransfer(writer)
      const chineseName = '中文文件名.txt'
      await transfer.clientExit(chineseName)
      const encoded = (output[0] as string).slice('#EXIT:'.length).trim()
      expect(new TextDecoder().decode(decodeBuffer(encoded))).toBe(chineseName)
    })

    test('should receive string with Chinese characters', async () => {
      const transfer = new TrzszTransfer(writer)
      const chineseName = '测试文件.bin'
      transfer.addReceivedData(`#EXIT:${encodeBuffer(strToUtf8(chineseName))}\n`)
      const msg = await transfer.recvExit()
      expect(msg).toBe(chineseName)
    })

    test('should send and receive config with Chinese escape chars', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.sendConfig({ binary: true }, [['中', '中中']], 0, 0)
      const data = output[0] as string
      const encoded = data.substring('#CFG:'.length).replace('\n', '')
      const decoded = new TextDecoder().decode(decodeBuffer(encoded))
      const config = JSON.parse(decoded)
      expect(config.binary).toBe(true)
      expect(config.escape_chars).toBeDefined()
    })
  })

  describe('stopped state', () => {
    test('should not add data when stopped', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.stopTransferring()
      transfer.addReceivedData('test data')
      await expect(transfer.recvAction()).rejects.toThrow('Stopped')
    })

    test('should throw when reading while stopped', async () => {
      const transfer = new TrzszTransfer(writer)
      await transfer.stopTransferring()
      await expect(transfer.recvConfig()).rejects.toThrow('Stopped')
    })
  })
})
