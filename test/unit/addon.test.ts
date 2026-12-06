// @vitest-environment jsdom
import type { Terminal } from '@xterm/xterm'
import { describe, test, expect, vi, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import AddonTrzsz from '../../src/web-demo/trzsz/addon'
import { TrzszTransfer } from '../../src/lib/transfer'
import { decodeBuffer, encodeBuffer } from '../../src/lib/comm'

function attach (): {
  addon: AddonTrzsz
  write: ReturnType<typeof vi.fn>
  writeln: ReturnType<typeof vi.fn>
  send: ReturnType<typeof vi.fn>
  onUploadPrompt: ReturnType<typeof vi.fn>
} {
  const addon = new AddonTrzsz()
  const write = vi.fn()
  const writeln = vi.fn()
  const send = vi.fn()
  const onUploadPrompt = vi.fn()
  addon.trzszAttach({
    socket: { send, readyState: WebSocket.OPEN } as unknown as WebSocket,
    term: { write, writeln } as unknown as Terminal,
    onUploadPrompt
  })
  return { addon, write, writeln, send, onUploadPrompt }
}

describe('browser transfer detection and download', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  test.each([['S', '1'], ['R', '1731176281510:7788'], ['D', '1']])('negotiates %s with a Windows-mode peer', async (direction, suffix) => {
    const { addon, send } = attach()
    const peer = new TrzszTransfer(data => {
      if (typeof data !== 'string') throw new Error('Unexpected binary frame')
      addon.consume(data)
    }, true)
    send.mockImplementation(data => peer.addReceivedData(data))
    addon.consume('::TRZSZ:TRANSFER:' + direction + ':1.2.1:')
    addon.consume(suffix + '\r\n')
    const sending = direction === 'R' ? addon.sendFiles([new File([], 'empty')]) : Promise.resolve()
    try {
      expect(await peer.recvAction()).toMatchObject({
        confirm: direction !== 'D', binary: false, newline: '!\n', support_dir: false
      })
      if (direction === 'D') return
      await peer.sendConfig({}, [], 0, 0)
      if (direction === 'S') await peer.sendFiles([], null)
      else {
        await peer.recvFiles(null, async () => ({
          getFileName: () => 'empty',
          getLocalName: () => 'empty',
          isDir: () => false,
          writeFile: vi.fn(),
          closeFile: vi.fn(),
          deleteFile: vi.fn()
        }), null)
      }
      expect(await peer.recvExit()).toBe('Success')
      await sending
    } finally {
      addon.dispose()
      await peer.cleanup()
    }
  })

  test.each([
    { id: '123', ending: '\r\n', type: 'EXIT' },
    { id: '123', ending: '\n', type: 'fail' },
    { id: '1', ending: '!\n', type: 'FAIL' }
  ])('a remote #$type before file selection dismisses the picker and restores the shell', async ({ id, ending, type }) => {
    const { addon, write, writeln, send, onUploadPrompt } = attach()
    const earlyConfig = '#CFG:' + encodeBuffer('{"quiet":true}') + ending
    addon.consume(`::TRZSZ:TRANSFER:R:1.2.1:${id}\r\n${earlyConfig}#${type[0]}`)
    const select = onUploadPrompt.mock.calls[0][0] as (files: File[]) => void
    addon.consume(type.slice(1) + ':' + encodeBuffer('remote ended') + ending + '终端$ ')
    await vi.waitFor(() => expect(onUploadPrompt).toHaveBeenLastCalledWith(null))
    expect(writeln).toHaveBeenCalledWith('Upload error: remote ended')
    expect(write.mock.calls.flat().join('').trimStart()).toBe('终端$ ')
    select([])
    addon.sendInput('pwd\r')
    expect(send.mock.calls.flat()).toEqual(['pwd\r'])
    addon.dispose()
  })

  test.each([{ id: '123', ending: '\n' }, { id: '1', ending: '!\n' }])('selection during a partial early config resumes upload ($id)', async ({ id, ending }) => {
    const { addon, send } = attach()
    const config = '#CFG:' + encodeBuffer('{"quiet":true}')
    addon.consume(`::TRZSZ:TRANSFER:R:1.2.1:${id}\n` + config.slice(0, 7))
    const sending = addon.sendFiles([new File([], 'empty')])
    const digest = createHash('md5').update('').digest()
    addon.consume([config.slice(7), '#SUCC:1', '#SUCC:' + encodeBuffer('empty'), '#SUCC:0', '#SUCC:' + encodeBuffer(digest), ''].join(ending))
    await sending
    expect(send.mock.calls.map(([frame]) => String(frame).split(':')[0])).toEqual(['#ACT', '#NUM', '#NAME', '#SIZE', '#MD5', '#EXIT'])
    addon.dispose()
  })

  test('declines duplicate upload names before overwrite can replace the first file', async () => {
    const { addon, send } = attach()
    addon.consume('::TRZSZ:TRANSFER:R:1.2.1\n#CFG:' + encodeBuffer('{"overwrite":true}') + '\n')
    await addon.sendFiles([new File([], 'same'), new File([], 'same')])
    expect(send.mock.calls.map(([frame]) => String(frame).split(':')[0])).toEqual(['#ACT', '#fail'])
    addon.dispose()
  })

  test('detects an upload banner split across frames, leaving preceding terminal text intact', () => {
    const { addon, write, onUploadPrompt } = attach()
    for (const char of 'terminal::TRZSZ:TRANSFER:R:1.2.1:123\r\n') addon.consume(char)
    expect(onUploadPrompt).toHaveBeenCalledOnce()
    expect(onUploadPrompt).toHaveBeenCalledWith(expect.any(Function))
    expect(write.mock.calls.flat().join('')).toBe('terminal')
    addon.dispose()
  })

  test('prints idle prompt suffixes exactly once and still recognizes a delayed banner', () => {
    vi.useFakeTimers()
    try {
      const { addon, write, onUploadPrompt } = attach()
      const output = (): string => write.mock.calls.flat().join('')
      addon.consume(':')
      vi.advanceTimersByTime(100)
      expect(output()).toBe(':')
      addon.consume('answer\r\nName:')
      vi.advanceTimersByTime(100)
      expect(output()).toBe(':answer\r\nName:')
      addon.consume(' value::TRZ')
      vi.advanceTimersByTime(100)
      const visible = ':answer\r\nName: value::TRZ'
      expect(output()).toBe(visible)
      addon.consume('SZ:TRANSFER:R:1.2.1:123\r\n')
      vi.advanceTimersByTime(100)
      expect(onUploadPrompt).toHaveBeenCalledWith(expect.any(Function))
      expect(output()).toBe(visible)
      addon.dispose()
      expect(output()).toBe(visible)
    } finally {
      vi.useRealTimers()
    }
  })

  test('disposal prints only the outstanding part of an idle suffix and cancels its timer', () => {
    vi.useFakeTimers()
    try {
      const { addon, write } = attach()
      addon.consume('shell:')
      vi.advanceTimersByTime(100)
      addon.consume(':TR')
      addon.dispose()
      vi.advanceTimersByTime(100)
      expect(write.mock.calls.flat().join('')).toBe('shell::TR')
    } finally {
      vi.useRealTimers()
    }
  })

  test('shows protocol-like shell text and malformed banners before a valid banner', async () => {
    const { addon, write, onUploadPrompt, send } = attach()
    const output = '中文 #CFG:example\n#ACT:example\n::TRZSZ:TRANSFER:S:wrong version\n::TRZSZ:TRANSFER:X:1.2.1\n'
    const bytes = new TextEncoder().encode(output)
    addon.consume(bytes.slice(0, 1).buffer)
    addon.consume(bytes.slice(1).buffer)
    expect(write.mock.calls.flat().join('')).toBe(output)
    expect(onUploadPrompt).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()

    addon.consume('::TRZSZ:TRANSFER:R:bad::TRZSZ:TRANSFER:R:1.2.1:123:0\r\r\n')
    expect(onUploadPrompt).toHaveBeenCalledOnce()
    expect(write.mock.calls.flat().join('')).toBe(output + '::TRZSZ:TRANSFER:R:bad')
    await addon.sendFiles([])
    addon.consume('shell prompt:')
    addon.dispose()
    expect(write.mock.calls.flat().join('')).toBe(output + '::TRZSZ:TRANSFER:R:badshell prompt:')
  })

  test('declines a directory-only upload without opening a picker and resumes the shell', async () => {
    const { addon, write, onUploadPrompt, send } = attach()
    addon.consume('::TRZSZ:TRANSFER:D:1.2.1\n')
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce())
    const action = send.mock.calls[0][0] as string
    expect(action).toMatch(/^#ACT:/)
    expect(JSON.parse(new TextDecoder().decode(decodeBuffer(action.slice(5).trim())))).toMatchObject({
      confirm: false, support_dir: false
    })
    expect(onUploadPrompt).not.toHaveBeenCalledWith(expect.any(Function))
    addon.consume('shell$ ')
    expect(write).toHaveBeenCalledWith('shell$ ')
    addon.dispose()
  })

  test.each(['R', 'S'])('Ctrl+C during %s sends one protocol cancellation and restores shell input and output', async direction => {
    const { addon, send, write } = attach()
    addon.sendInput('before\r')
    addon.consume(`::TRZSZ:TRANSFER:${direction}:1.2.1\n#CFG:${encodeBuffer('{}')}\n`)
    const pending = direction === 'R' ? addon.sendFiles([new File([], 'empty')]) : Promise.resolve()
    if (direction === 'S') addon.consume('#NUM:1\n')
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(direction === 'R' ? '#NUM:1\n' : '#SUCC:1\n'))

    addon.sendInput('echo wrong\r')
    addon.sendInput('\x03')
    addon.sendInput('\x03')
    addon.consume('#SUCC:1\n')
    await vi.waitFor(() => expect(send.mock.calls.at(-1)?.[0]).toMatch(/^#fail:/), { timeout: 2000 })
    await pending
    addon.consume('shell$ ')
    addon.sendInput('after\r')
    expect(write).toHaveBeenCalledWith('shell$ ')
    expect(send.mock.calls.map(([data]) => String(data))).toEqual([
      'before\r', expect.stringMatching(/^#ACT:/), direction === 'R' ? '#NUM:1\n' : '#SUCC:1\n',
      expect.stringMatching(/^#fail:/), 'after\r'
    ])
    addon.dispose()
  })

  test.each([['R', 'fail'], ['S', 'FAIL'], ['S', 'EXIT']])('%s restores the shell immediately after remote #%s', async (direction, frame) => {
    vi.useFakeTimers()
    const { addon, send, write, writeln } = attach()
    try {
      addon.consume(`::TRZSZ:TRANSFER:${direction}:1.2.1\n`)
      const uploading = direction === 'R' ? addon.sendFiles([new File([], 'empty')]) : Promise.resolve()
      addon.consume(`#${frame}:${encodeBuffer('peer stopped')}\r\n终端 `)
      const prompt = new TextEncoder().encode('💡$ ')
      addon.consume(prompt.slice(0, 2).buffer)
      addon.consume(prompt.slice(2).buffer)
      await vi.advanceTimersByTimeAsync(0)
      expect(writeln).toHaveBeenCalledWith(expect.stringContaining('peer stopped'))
      expect(write.mock.calls.flat().join('')).toBe('终端 💡$ ')
      await uploading
      addon.consume('more output\n')
      addon.sendInput('echo ok\r')
      expect(write.mock.calls.flat().join('')).toBe('终端 💡$ more output\n')
      expect(send.mock.calls.flat()).toEqual([expect.stringMatching(/^#ACT:/), 'echo ok\r'])
    } finally {
      addon.dispose()
      vi.useRealTimers()
    }
  })

  test('a new transfer banner split across the end of a failed download and later frames starts normally', async () => {
    const { addon, write, send } = attach()
    const initial = '::TRZSZ:TRANSFER:S:1.2.1\n#fail:' + encodeBuffer('first ended') + '\n$ ::TRZ'
    addon.consume(new TextEncoder().encode(initial).buffer)
    addon.consume('SZ:TRANSFER:S:1.2.1\r\n')
    addon.consume('#CFG:' + encodeBuffer('{"quiet":true}') + '\n#NUM:0\n')
    await vi.waitFor(() => expect(send.mock.calls.at(-1)?.[0]).toMatch(/^#EXIT:/))
    expect(write.mock.calls.flat().join('')).toBe('$ ')
    expect(send.mock.calls.map(([line]) => String(line).split(':')[0])).toEqual(['#ACT', '#ACT', '#SUCC', '#EXIT'])
    addon.dispose()
  })

  test('disconnect during cancellation suppresses stale frames even after reattachment', async () => {
    vi.useFakeTimers()
    try {
      const { addon, send } = attach()
      addon.consume('::TRZSZ:TRANSFER:S:1.2.1\n')
      await vi.advanceTimersByTimeAsync(0)
      addon.sendInput('\x03')
      await vi.advanceTimersByTimeAsync(50)
      addon.dispose()
      addon.sendInput('offline')
      const nextSend = vi.fn()
      const socket = { send: nextSend, readyState: Number(WebSocket.OPEN) }
      const term = { write: vi.fn(), writeln: vi.fn() }
      addon.trzszAttach({ socket: socket as unknown as WebSocket, term: term as unknown as Terminal })
      await vi.advanceTimersByTimeAsync(1000)
      expect(send).toHaveBeenCalledTimes(1)
      expect(term.writeln).not.toHaveBeenCalled()
      expect(nextSend).not.toHaveBeenCalled()
      socket.readyState = WebSocket.CLOSING
      addon.sendInput('closing')
      expect(nextSend).not.toHaveBeenCalled()
      addon.dispose()
    } finally {
      vi.useRealTimers()
    }
  })

  test('reports an unexpected directory config before receiving any names or sizes', async () => {
    const { addon, send } = attach()
    addon.consume(`::TRZSZ:TRANSFER:S:1.2.1\n#CFG:${encodeBuffer('{"directory":true}')}\n`)
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    const [action, error] = send.mock.calls.map(([line]) => line as string)
    expect(JSON.parse(new TextDecoder().decode(decodeBuffer(action.slice(5).trim())))).toMatchObject({
      confirm: true, support_dir: false
    })
    expect(error).toMatch(/^#fail:/)
    expect(new TextDecoder().decode(decodeBuffer(error.slice(6).trim()))).toContain('Directory transfers')
    addon.dispose()
  })

  test('keeps raw bytes after a download banner in the same frame', async () => {
    const { addon, send } = attach()
    const publish = vi.fn(() => 'blob:test')
    vi.stubGlobal('URL', { createObjectURL: publish, revokeObjectURL: vi.fn() })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const payload = Uint8Array.of(0xff, 0x80, 0x0a)
    const digest = createHash('md5').update(payload).digest()
    const header = ['::TRZSZ:TRANSFER:S:1.2.1:123', `#CFG:${encodeBuffer('{"binary":true}')}`, '#NUM:1',
      `#NAME:${encodeBuffer('raw.bin')}`, '#SIZE:3', '#DATA:3', ''].join('\n')
    const frame = Buffer.concat([Buffer.from(header), payload, Buffer.from(`#MD5:${encodeBuffer(digest)}\n`)])
    addon.consume(new Uint8Array(frame).buffer)
    await vi.waitFor(() => expect(send.mock.calls.flat().some(line => String(line).startsWith('#EXIT:'))).toBe(true))
    expect(publish).toHaveBeenCalledOnce()
    addon.dispose()
  })

  test('quiet uploads complete without terminal or panel progress', async () => {
    const { addon, send, write, writeln } = attach()
    const log = vi.fn()
    addon.setOnLog(log)
    const checksum = createHash('md5').update('').digest()
    addon.consume(['::TRZSZ:TRANSFER:R:1.2.1', `#CFG:${encodeBuffer('{"quiet":true}')}`, '#SUCC:1',
      `#SUCC:${encodeBuffer('empty')}`, '#SUCC:0', `#SUCC:${encodeBuffer(checksum)}`, ''].join('\n'))
    await addon.sendFiles([new File([], 'empty')])
    expect(send.mock.calls.at(-1)?.[0]).toMatch(/^#EXIT:/)
    expect(write).not.toHaveBeenCalled()
    expect(writeln).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    addon.dispose()
  })

  test.each([
    { quiet: true, valid: true }, { quiet: true, valid: false },
    { quiet: false, valid: true }, { quiet: false, valid: false }
  ])('download verifies before saving (quiet $quiet, valid $valid)', async ({ quiet, valid }) => {
    const { addon, send, write, writeln } = attach()
    const log = vi.fn()
    addon.setOnLog(log)
    const publish = vi.fn(() => 'blob:test')
    vi.stubGlobal('URL', { createObjectURL: publish, revokeObjectURL: vi.fn() })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const digest = createHash('md5').update(valid ? 'x' : 'y').digest()
    const frames = ['::TRZSZ:TRANSFER:S:1.2.1:123', `#CFG:${encodeBuffer(JSON.stringify({ quiet }))}`, '#NUM:1',
      `#NAME:${encodeBuffer('x.bin')}`, '#SIZE:1', `#DATA:${encodeBuffer('x')}`, `#MD5:${encodeBuffer(digest)}`]
    addon.consume(frames.join('\n') + '\n')
    await vi.waitFor(() => {
      expect(send.mock.calls.flat().some(line => String(line).startsWith(valid ? '#EXIT:' : '#fail:'))).toBe(true)
    })
    expect(publish).toHaveBeenCalledTimes(valid ? 1 : 0)
    const terminalOutput = [...write.mock.calls, ...writeln.mock.calls].flat().join('\n')
    const logOutput = log.mock.calls.flat().join('\n')
    for (const output of [terminalOutput, logOutput]) {
      if (quiet && valid) expect(output).toBe('')
      if (quiet) expect(output).not.toMatch(/Receiving|Progress:|x\.bin/)
      else expect(output).toContain('Progress:')
      if (!valid) expect(output).toContain('Check MD5 failed')
    }
    addon.dispose()
  })
})
