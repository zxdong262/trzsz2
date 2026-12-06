/**
 * trzsz2: https://github.com/trzsz/trzsz2
 * Copyright(c) 2024 trzsz2 contributors
 * @license MIT
 */

import { describe, test, expect } from 'vitest'
import { runInNewContext } from 'node:vm'
import { TrzszBuffer } from '../../src/lib/buffer'

describe('TrzszBuffer', () => {
  describe('readLine', () => {
    test('reads sliced typed arrays and ArrayBuffers created in another realm', async () => {
      const buffer = new TrzszBuffer()
      const view: Uint8Array = runInNewContext('Uint8Array.of(0, 65, 66, 0).subarray(1, 3)')
      const tail: ArrayBuffer = runInNewContext('Uint8Array.of(67, 10).buffer')
      buffer.addBuffer(view)
      buffer.addBuffer(tail)
      expect(await buffer.readLine()).toBe('ABC')
    })

    test('should read line after add buffer', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('test message\n')
      expect(await tb.readLine()).toBe('test message')
    })

    test('should read line before add buffer', async () => {
      const tb = new TrzszBuffer()
      queueMicrotask(() => tb.addBuffer('test message\n'))
      expect(await tb.readLine()).toBe('test message')
    })

    test('should read line from two buffers', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('test ')
      queueMicrotask(() => tb.addBuffer('message\n'))
      expect(await tb.readLine()).toBe('test message')
    })

    test('should read lines from mix buffer', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('test\nmessage\n')
      expect(await tb.readLine()).toBe('test')
      expect(await tb.readLine()).toBe('message')
    })

    test('should read multiple lines', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('1test message1\n')
      tb.addBuffer('2test message2\n')
      expect(await tb.readLine()).toBe('1test message1')
      expect(await tb.readLine()).toBe('2test message2')
      tb.addBuffer('3test message3\n')
      expect(await tb.readLine()).toBe('3test message3')
    })

    test('should read a long line', async () => {
      const tb = new TrzszBuffer()
      const partA = 'A'.repeat(100)
      const partB = 'B'.repeat(200)
      const partC = 'C'.repeat(300)
      tb.addBuffer(partA)
      tb.addBuffer(partB)
      tb.addBuffer(partC)
      queueMicrotask(() => tb.addBuffer('D\n'))
      expect(await tb.readLine()).toBe(partA + partB + partC + 'D')
    })

    test('should read line from blob', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer(new Blob(['test ']))
      queueMicrotask(() => tb.addBuffer(new Blob(['message\n'])))
      expect(await tb.readLine()).toBe('test message')
    })

    test('should throw on interrupted', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('test\x03message\n')
      await expect(tb.readLine()).rejects.toThrow('Interrupted')
      tb.addBuffer('test\nmessage\x03\n')
      expect(await tb.readLine()).toBe('test')
      await expect(tb.readLine()).rejects.toThrow('Interrupted')
    })
  })

  describe('readBinary', () => {
    test('should read binary after add buffer', async () => {
      const tb = new TrzszBuffer()
      const uint8 = new Uint8Array(300)
      for (let i = 0; i < uint8.length; i++) {
        uint8[i] = i & 0xff
      }
      tb.addBuffer(uint8.buffer)
      expect(await tb.readBinary(100)).toStrictEqual(uint8.subarray(0, 100))
      expect(await tb.readBinary(200)).toStrictEqual(uint8.subarray(100))
    })

    test('should read binary before add buffer', async () => {
      const tb = new TrzszBuffer()
      const uint8 = new Uint8Array(300)
      for (let i = 0; i < uint8.length; i++) {
        uint8[i] = i & 0xff
      }
      queueMicrotask(() => tb.addBuffer(uint8.buffer))
      expect(await tb.readBinary(100)).toStrictEqual(uint8.subarray(0, 100))
      expect(await tb.readBinary(200)).toStrictEqual(uint8.subarray(100))
    })

    test('should read binary from two buffers', async () => {
      const tb = new TrzszBuffer()
      const uint8 = new Uint8Array(200)
      for (let i = 0; i < uint8.length; i++) {
        uint8[i] = i & 0xff
      }
      tb.addBuffer(uint8.subarray(0, 100))
      queueMicrotask(() => tb.addBuffer(uint8.buffer.slice(100)))
      expect(await tb.readBinary(200)).toStrictEqual(uint8)
      tb.addBuffer(uint8.buffer)
      expect(await tb.readBinary(200)).toStrictEqual(uint8)
    })
  })

  describe('error handling', () => {
    test('should throw on unsupported buffer type', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer(123 as any)
      await expect(tb.readLine()).rejects.toThrow('not supported')
    })

    test('should stop while reading', async () => {
      const tb = new TrzszBuffer()
      queueMicrotask(() => tb.stopBuffer())
      await expect(tb.readLine()).rejects.toThrow('Stopped')
    })
  })

  test('later protocol reads preserve bytes retained by a file writer', async () => {
    const tb = new TrzszBuffer()
    tb.addBuffer('abcd#SUCC:4\n')
    const first = await tb.readBinary(2)
    const second = await tb.readBinary(2)
    expect(await tb.readLine()).toBe('#SUCC:4')
    expect([...first, ...second]).toEqual([97, 98, 99, 100])
  })

  test('draining drops the unread tail of a partially consumed frame', async () => {
    const tb = new TrzszBuffer()
    tb.addBuffer('used\nstale\n')
    expect(await tb.readLine()).toBe('used')
    tb.drainBuffer()
    tb.addBuffer('fresh\n')
    expect(await tb.readLine()).toBe('fresh')
  })

  test('stopping during a fragmented read rejects it and permits the next read', async () => {
    const tb = new TrzszBuffer()
    tb.addBuffer(new Blob(['ab']))
    const pending = tb.readBinary(4)
    tb.stopBuffer()
    await expect(pending).rejects.toThrow('Stopped')
    tb.addBuffer('next\n')
    expect(await tb.readLine()).toBe('next')
  })

  describe('drainBuffer', () => {
    test('should drain buffer', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('old message\n')
      tb.drainBuffer()
      tb.addBuffer('new message\n')
      expect(await tb.readLine()).toBe('new message')
    })
  })

  test('serializes mixed reads in call order for both cached and delayed input', async () => {
    const tb = new TrzszBuffer()
    tb.addBuffer('skip\na\nbc')
    await tb.readLine()
    const line = tb.readLine()
    const bytes = tb.readBinary(3)
    const windows = tb.readLineOnWindows()
    tb.addBuffer('d#MTIME:-42!')
    expect(await Promise.all([line, bytes, windows])).toEqual(['a', Uint8Array.of(98, 99, 100), '#MTIME:-42'])
  })

  test('draining cancels cached and queued reads without consuming replacement input', async () => {
    const tb = new TrzszBuffer()
    tb.addBuffer('used\nstale\n')
    await tb.readLine()
    const old = Promise.allSettled([tb.readLine(), tb.readLine()])
    tb.drainBuffer()
    tb.addBuffer('new\n')
    expect((await old).map(result => result.status)).toEqual(['rejected', 'rejected'])
    expect(await tb.readLine()).toBe('new')
  })

  test('a pending Blob conversion does not block cancellation or consume future input', async () => {
    let finish: (value: ArrayBuffer) => void = () => {}
    const blob = new Blob()
    blob.arrayBuffer = async () => await new Promise(resolve => { finish = resolve })
    const tb = new TrzszBuffer()
    tb.addBuffer(blob)
    const pending = tb.readLine()
    tb.stopBuffer()
    await expect(pending).rejects.toThrow('Stopped')
    tb.addBuffer('next\n')
    const next = tb.readLine()
    finish(new Uint8Array([10]).buffer)
    expect(await next).toBe('next')
  })

  describe('readLineOnWindows', () => {
    test('should read line on windows', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('#DATA:test message\t1+/=!')
      expect(await tb.readLineOnWindows()).toBe('#DATA:testmessage1+/=')
      tb.addBuffer('\x1b[01;32mABC\x1b[01;34mdef!\x1b[00m')
      expect(await tb.readLineOnWindows()).toBe('ABCdef')
      tb.addBuffer('\x1b[29CAAA\x1b[KBBB' + 'C'.repeat(200) + '!')
      expect(await tb.readLineOnWindows()).toBe('AAABBB' + 'C'.repeat(200))
    })

    test('should handle cursor home and duplicate characters', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('\r\n\x1b[90C')
      tb.addBuffer('#SUCC:eJzy8XR29Qt21TMCBAAA//8')
      tb.addBuffer('\r\n\x1b[25;119H8MnwJk!')
      expect(await tb.readLineOnWindows()).toBe('#SUCC:eJzy8XR29Qt21TMCBAAA//8MnwJk')
    })

    test('should handle complex escape sequences', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('\x1b[238X\x1b[238C\x1b[60;198H\x1b[?25h\x1b[H!\x1b[60;198H')
      tb.addBuffer('\x1b[?25l#SUCC:65536! \x08\x1b[?25h\x1b[?25lSoft\x1b[!pReset!')
      expect(await tb.readLineOnWindows()).toBe('#SUCC:65536')
      expect(await tb.readLineOnWindows()).toBe('SoftReset')
    })

    test('should handle more escape sequences', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('U4bz/o\x08\x1b[?25h\x1b[?25l\x1b[Hp\x1b[60;238H\x1b[?25h\x1b[?25l\r\np7bu8!')
      expect(await tb.readLineOnWindows()).toBe('U4bz/op7bu8')
      tb.addBuffer('hnWwqzbHU\x1b[199X\x1b[199C\x1b[60;40H\x1b[?25h\x1b[?25lUUcczgV!')
      expect(await tb.readLineOnWindows()).toBe('hnWwqzbHUUUcczgV')
      tb.addBuffer('8yOf8lh\x08\x1b[?25h\x1b[?25l\x1b[Hb\x1b[60;238H\x1b[?25h\x1b[?25l\r\ni2Czew!')
      expect(await tb.readLineOnWindows()).toBe('8yOf8lhi2Czew')
    })

    test('should throw on interrupted', async () => {
      const tb = new TrzszBuffer()
      tb.addBuffer('test\x03message!')
      await expect(tb.readLineOnWindows()).rejects.toThrow('Interrupted')
    })
  })
})
