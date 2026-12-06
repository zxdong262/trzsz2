import React, { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import AddonTrzsz, { type SelectUploadFiles } from './trzsz/addon.js'

const App: React.FC = () => {
  const terminalRef = useRef<HTMLDivElement | null>(null)
  const [uploadPrompt, setUploadPrompt] = useState<{ id: number, select: SelectUploadFiles } | null>(null)
  const [logs, setLogs] = useState<string[]>([])

  useEffect(() => {
    if (terminalRef.current == null) return

    const term = new Terminal({
      fontFamily: 'Menlo, Monaco, "Courier New", monospace',
      fontSize: 14,
      theme: {
        background: '#1e1e1e'
      }
    })

    term.loadAddon(new WebLinksAddon())

    const addon = new AddonTrzsz()
    let requestId = 0

    // Set up log callback to display logs in the bottom div
    addon.setOnLog((message) => {
      const timestamp = new Date().toLocaleTimeString()
      setLogs(prev => [...prev.slice(-199), `[${timestamp}] ${message}`])
    })

    term.loadAddon(addon)

    term.open(terminalRef.current)

    // Connect to WebSocket server
    const websocket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/terminal`)

    websocket.binaryType = 'arraybuffer'

    websocket.onopen = () => {
      console.log('WebSocket connected')
      term.writeln('Connected to server (Trzsz Client)')
    }

    websocket.onmessage = (event) => {
      // Pass all data to addon for trzsz protocol detection
      addon.consume(event.data)
    }

    websocket.onclose = (event) => {
      setUploadPrompt(null)
      addon.dispose()
      console.log('WebSocket closed:', event.code, event.reason)
      term.writeln(`\r\nConnection closed: ${event.code} ${event.reason}`)
    }

    websocket.onerror = (error) => {
      console.error('WebSocket error:', error)
      term.writeln('\r\nWebSocket error occurred')
    }

    term.onData(data => addon.sendInput(data))

    addon.trzszAttach({
      socket: websocket,
      term,
      onUploadPrompt: select => setUploadPrompt(select == null ? null : { id: ++requestId, select })
    })

    return () => {
      websocket.onclose = null
      websocket.onmessage = null
      websocket.close()
      term.dispose()
    }
  }, [])

  return (
    <div style={{ width: '100vw', height: '100vh', backgroundColor: '#1e1e1e', display: 'flex', flexDirection: 'column' }}>
      <div ref={terminalRef} style={{ flex: 1, minHeight: 0 }} />
      {uploadPrompt != null && (
        <div key={uploadPrompt.id} style={{ padding: '8px', color: '#ccc' }}>
          <label>
            Upload files
            <input
              type='file'
              multiple
              onChange={event => uploadPrompt.select(Array.from(event.currentTarget.files ?? []))}
              ref={input => { if (input != null) input.oncancel = () => uploadPrompt.select([]) }}
            />
          </label>
          <button type='button' onClick={() => uploadPrompt.select([])}>Cancel upload</button>
        </div>
      )}
      <div
        style={{
          height: '200px',
          backgroundColor: '#0d0d0d',
          borderTop: '1px solid #333',
          overflow: 'auto',
          padding: '8px',
          fontFamily: 'Menlo, Monaco, "Courier New", monospace',
          fontSize: '12px',
          color: '#ccc'
        }}
      >
        <div style={{ marginBottom: '4px', color: '#888' }}>--- Transfer Logs ---</div>
        {logs.map((log, index) => (
          <div key={index} style={{ marginBottom: '2px' }}>{log}</div>
        ))}
      </div>
    </div>
  )
}

export default App
