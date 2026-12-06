// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import App from '../../src/web-demo/App'
import { decodeBuffer, encodeBuffer } from '../../src/lib/comm'

const { onData } = vi.hoisted(() => ({ onData: vi.fn<(callback: (text: string) => void) => void>() }))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    loadAddon (): void {}
    open (): void {}
    onData = onData
    write (): void {}
    writeln (): void {}
    dispose (): void {}
  }
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: vi.fn() }))

describe('browser upload picker', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test('an expired file dialog cannot accept or decline a newer upload request', async () => {
    const socket = { readyState: WebSocket.OPEN, onmessage: (_event: { data: string }) => {}, send: vi.fn(), close: vi.fn() }
    vi.stubGlobal('WebSocket', Object.assign(vi.fn(function () { return socket }), { OPEN: WebSocket.OPEN }))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      const banner = '::TRZSZ:TRANSFER:R:1.2.1\n'
      await act(async () => root.render(createElement(App)))
      await act(async () => socket.onmessage({ data: banner }))
      const expired = container.querySelector('input') as HTMLInputElement
      await act(async () => socket.onmessage({ data: '#EXIT:' + encodeBuffer('cancelled') + '\n' + banner }))
      const current = container.querySelector('input')
      expect(current).not.toBeNull()
      expect(current).not.toBe(expired)
      await act(async () => expired.dispatchEvent(new Event('cancel', { bubbles: true })))
      expect(socket.send).not.toHaveBeenCalled()
      expect(container.querySelector('input')).toBe(current)
      await act(async () => container.querySelector('button')?.click())
      expect(socket.send).toHaveBeenCalledTimes(1)
      expect(container.querySelector('input')).toBeNull()
    } finally {
      await act(async () => root.unmount())
    }
  })

  test.each(['dialog cancel', 'cancel button', 'Ctrl+C', 'select file'])('%s replies to the pending upload request', async choice => {
    const socket = { readyState: WebSocket.OPEN, onmessage: (_event: { data: string }) => {}, send: vi.fn(), close: vi.fn() }
    vi.stubGlobal('WebSocket', Object.assign(vi.fn(function () { return socket }), { OPEN: WebSocket.OPEN }))
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click')
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => root.render(createElement(App)))
      await act(async () => socket.onmessage({ data: '::TRZSZ:TRANSFER:R:1.2.1:123\n' }))
      const picker = container.querySelector('input[type="file"]') as HTMLInputElement
      expect(picker).toBeTruthy()
      expect(inputClick).not.toHaveBeenCalled()
      expect(socket.send).not.toHaveBeenCalled()
      await act(async () => {
        if (choice === 'dialog cancel') picker.dispatchEvent(new Event('cancel', { bubbles: true }))
        else if (choice === 'Ctrl+C') {
          const [type] = onData.mock.lastCall ?? []
          type?.('ls\r')
          type?.('\x03')
        } else if (choice === 'cancel button') container.querySelector('button')?.click()
        else {
          // An empty file exercises selection and a full handshake without a native file dialog.
          const digest = Uint8Array.from(Buffer.from('d41d8cd98f00b204e9800998ecf8427e', 'hex'))
          socket.onmessage({ data: `#CFG:${encodeBuffer('{}')}\n#SUCC:1\n#SUCC:${encodeBuffer('empty')}\n#SUCC:0\n#SUCC:${encodeBuffer(digest)}\n` })
          Object.defineProperty(picker, 'files', { value: [new File([], 'empty')] })
          picker.dispatchEvent(new Event('change', { bubbles: true }))
        }
      })
      expect(container.querySelector('input[type="file"]')).toBeNull()
      const messages = socket.send.mock.calls.map(([line]) => String(line))
      expect(messages[0]).toMatch(/^#ACT:/)
      expect(JSON.parse(new TextDecoder().decode(decodeBuffer(messages[0].slice(5).trim())))).toMatchObject({
        confirm: choice === 'select file', support_dir: false
      })
      if (choice === 'select file') expect(messages.at(-1)).toMatch(/^#EXIT:/)
      else expect(messages).toHaveLength(1)
    } finally {
      await act(async () => root.unmount())
    }
  })
})
