import type { Terminal } from '@xterm/xterm'
import {
  TrzszTransfer,
  TrzszBuffer,
  TrzszError,
  checkDuplicateNames,
  type TrzszFileReader,
  type TrzszFileWriter,
  type OpenSaveFile,
  type ProgressCallback
} from '../../lib/index'

/**
 * File reader implementation for browser File objects
 */
class BrowserFileReader implements TrzszFileReader {
  private readonly file: File
  private readonly relPath: string[]
  private readonly pathId: number
  private offset: number = 0
  private closed: boolean = false

  constructor (file: File, pathId: number = 0, relPath: string[] = [file.name]) {
    this.file = file
    this.pathId = pathId
    this.relPath = relPath
  }

  getPathId (): number {
    return this.pathId
  }

  getRelPath (): string[] {
    return this.relPath
  }

  isDir (): boolean {
    return false
  }

  getSize (): number {
    return this.file.size
  }

  getMtime (): number {
    return this.file.lastModified
  }

  async readFile (buf: ArrayBuffer): Promise<Uint8Array> {
    if (this.closed) {
      return new Uint8Array(0)
    }

    const remaining = this.file.size - this.offset
    if (remaining <= 0) {
      return new Uint8Array(0)
    }

    const readSize = Math.min(remaining, buf.byteLength)
    const slice = this.file.slice(this.offset, this.offset + readSize)
    const arrayBuffer = await slice.arrayBuffer()
    const data = new Uint8Array(arrayBuffer)
    this.offset += data.length

    return data
  }

  closeFile (): void {
    this.closed = true
  }
}

/**
 * File writer implementation for browser downloads
 */
class BrowserFileWriter implements TrzszFileWriter {
  private readonly fileName: string
  private readonly localName: string
  private chunks: ArrayBuffer[] = []
  private closed: boolean = false

  constructor (fileName: string) {
    this.fileName = fileName
    this.localName = fileName
  }

  getFileName (): string {
    return this.fileName
  }

  getLocalName (): string {
    return this.localName
  }

  isDir (): boolean {
    return false
  }

  async writeFile (buf: Uint8Array): Promise<void> {
    if (this.closed) return
    this.chunks.push(new Uint8Array(buf).buffer)
  }

  setMtime (_mtime: number): void {
    // Browser downloads don't support setting mtime
  }

  async deleteFile (): Promise<string> {
    this.chunks = []
    this.closed = true
    return this.localName
  }

  closeFile (): void {
    if (this.closed) return
    this.closed = true
  }

  save (): void {
    // Publish the download after the peer checksum has been verified.
    const blob = new Blob(this.chunks, { type: 'application/octet-stream' })
    this.chunks = []
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = this.fileName
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }
}

/**
 * Progress callback implementation
 */
class TerminalProgress implements ProgressCallback {
  private readonly term: Terminal
  private readonly onLog: ((message: string) => void) | null
  private fileName: string = ''
  private fileSize: number = 0
  private startTime: number = 0
  private lastStep: number = 0
  private lastTime: number = 0

  constructor (term: Terminal, onLog: ((message: string) => void) | null, private readonly saveFile: () => void) {
    this.term = term
    this.onLog = onLog
  }

  private logToDiv (message: string): void {
    if (this.onLog != null) {
      this.onLog(message)
    }
  }

  onNum (num: number): void {
    const msg = `Receiving ${num} file(s)...`
    this.term.writeln(`\r\n${msg}`)
    this.logToDiv(msg)
  }

  onName (name: string): void {
    this.fileName = name
    const msg = `File: ${name}`
    this.term.writeln(`\r\n${msg}`)
    this.logToDiv(msg)
    this.startTime = Date.now()
    this.lastStep = 0
    this.lastTime = this.startTime
  }

  onSize (size: number): void {
    this.fileSize = size
    const sizeStr = this.formatSize(size)
    const msg = `Size: ${sizeStr}`
    this.term.writeln(msg)
    this.logToDiv(msg)
  }

  onStep (step: number): void {
    const percent = this.fileSize > 0 ? Math.round((step / this.fileSize) * 100) : 0

    // Calculate speed
    const now = Date.now()
    const timeDiff = now - this.lastTime
    const stepDiff = step - this.lastStep
    let speedStr = ''

    if (timeDiff > 500 && stepDiff > 0) {
      const speed = (stepDiff / timeDiff) * 1000 // bytes per second
      speedStr = ` ${this.formatSize(speed)}/s`
      this.lastStep = step
      this.lastTime = now
    }

    const doneStr = this.formatSize(step)
    const totalStr = this.formatSize(this.fileSize)
    const msg = `Progress: ${percent}% (${doneStr}/${totalStr})${speedStr}`
    this.term.write(`\r${msg}`)
    this.logToDiv(msg)
  }

  onDone (): void {
    this.saveFile()
    const msg = `File "${this.fileName}" saved successfully.`
    this.term.writeln(`\r\n${msg}`)
    this.logToDiv(msg)
  }

  private formatSize (bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  }
}

const marker = '::TRZSZ:TRANSFER:'
// Peers can include a numeric session ID and tunnel port after the version.
const banner = /::TRZSZ:TRANSFER:([SRD]):\d+\.\d+\.\d+(?::(\d+)(?::\d+)?)?\r*\n$/

export type SelectUploadFiles = (files: File[]) => void
type UploadPrompt = (select: SelectUploadFiles | null) => void

export default class AddonTrzsz {
  private readonly decoder = new TextDecoder()
  private readonly encoder = new TextEncoder()
  private bannerTail = ''
  private visibleTailLength = 0
  private bannerTimer?: ReturnType<typeof setTimeout>
  private socket: WebSocket | null = null
  private term: Terminal | null = null
  private transfer: TrzszTransfer | null = null
  private onUploadPrompt?: UploadPrompt
  private pickerBuffer?: TrzszBuffer
  private onLog: ((message: string) => void) | null = null
  private awaitingFiles = false
  private remoteIsWindows = false

  constructor () {
    this.log('Trzsz addon initialized')
  }

  private log (...args: any[]): void {
    const message = args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : String(arg)).join(' ')
    console.log('[Trzsz]', message)
    if (this.onLog != null) {
      this.onLog(message)
    }
  }

  private error (...args: any[]): void {
    const message = args.map(arg => typeof arg === 'object' ? JSON.stringify(arg) : String(arg)).join(' ')
    console.error('[Trzsz Error]', message)
    if (this.onLog != null) {
      this.onLog('[Error] ' + message)
    }
  }

  private termLog (message: string, writeToTerm: boolean = true): void {
    if (this.onLog != null) {
      this.onLog(message)
    }
    if (writeToTerm && this.term != null) {
      this.term.writeln(message)
    }
  }

  activate (terminal: Terminal): void {
    this.term = terminal
  }

  setOnLog (callback: (message: string) => void): void {
    this.onLog = callback
  }

  dispose (): void {
    void this.transfer?.stopTransferring()
    void this.transfer?.cleanup()
    this.pickerBuffer?.stopBuffer()
    this.pickerBuffer = undefined
    this.transfer = null
    clearTimeout(this.bannerTimer)
    const tail = this.bannerTail.slice(this.visibleTailLength) + this.decoder.decode()
    if (tail.length > 0) this.term?.write(tail)
    this.awaitingFiles = false
    this.bannerTail = ''
    this.visibleTailLength = 0
    this.onUploadPrompt = undefined
    this.socket = null
    this.term = null
    this.onLog = null
  }

  /**
   * Attach trzsz to WebSocket and terminal
   */
  trzszAttach (ctx: { socket: WebSocket, term: Terminal, onUploadPrompt?: UploadPrompt }): void {
    this.socket = ctx.socket
    this.term = ctx.term
    this.socket.binaryType = 'arraybuffer'
    this.onUploadPrompt = ctx.onUploadPrompt
    this.log('trzszAttach called')
  }

  sendInput (data: string): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return
    if (this.transfer == null) this.socket.send(data)
    else if (data === '\x03') {
      if (this.awaitingFiles) void this.sendFiles([])
      else void this.transfer.stopTransferring()
    }
  }

  /**
   * Consume incoming data from WebSocket
   */
  consume (data: ArrayBuffer | Uint8Array | string): void {
    // WebSocket text frames are UTF-8, including shell output following the final frame.
    const input = typeof data === 'string'
      ? this.encoder.encode(data)
      : ArrayBuffer.isView(data) ? data : new Uint8Array(data)
    if (this.pickerBuffer != null) {
      this.pickerBuffer.addBuffer(input)
      return
    }
    if (this.transfer != null) {
      this.transfer.addReceivedData(input)
      return
    }
    if (this.socket == null || this.term == null) return

    // Decode terminal text only through the banner newline. Any bytes after it
    // belong to the transfer and may already contain a binary payload.
    let offset = 0
    while (offset < input.length) {
      const newline = input.indexOf(10, offset)
      const end = newline < 0 ? input.length : newline + 1
      const line = this.decoder.decode(input.subarray(offset, end), { stream: true })
      const direction = this.consumeTerminalText(line)
      offset = end
      if (direction === undefined) continue

      const socket = this.socket
      const transfer = new TrzszTransfer(data => {
        if (this.transfer === transfer && socket.readyState === WebSocket.OPEN) socket.send(data)
      })
      this.transfer = transfer
      if (direction === 'R' && this.onUploadPrompt != null) {
        this.awaitingFiles = true
        const buffer = new TrzszBuffer()
        this.pickerBuffer = buffer
        if (end < input.length) buffer.addBuffer(input.subarray(end))
        void this.watchUploadPrompt(transfer, buffer, this.remoteIsWindows)
        this.onUploadPrompt(files => {
          if (this.transfer === transfer) void this.sendFiles(files)
        })
      } else if (direction === 'S') {
        if (end < input.length) transfer.addReceivedData(input.subarray(end))
        void this.startReceiveTransfer(transfer, this.term)
      } else {
        this.awaitingFiles = true
        if (direction === 'D') this.termLog('Directory uploads are unavailable in this demo.')
        void this.sendFiles([])
      }
      return
    }
  }

  private async watchUploadPrompt (transfer: TrzszTransfer, buffer: TrzszBuffer, windows: boolean): Promise<void> {
    try {
      while (this.pickerBuffer === buffer) {
        const line = windows ? await buffer.readLineOnWindows() : await buffer.readLine()
        if (this.pickerBuffer !== buffer) return
        if (this.awaitingFiles) {
          const end = /#(fail|FAIL|EXIT):([A-Za-z0-9+/=]*)\r?$/.exec(line)
          if (end != null) throw new TrzszError(end[2], end[1], true)
        }
        // Preserve early CFG and other replies. If selection occurs mid-line,
        // finish that line here, then hand its unread suffix to the upload.
        transfer.addReceivedData(line + (windows ? '!' : '\n'))
        if (!this.awaitingFiles) {
          this.pickerBuffer = undefined
          for (const frame of buffer.takeRemainingInput()) transfer.addReceivedData(frame)
          return
        }
      }
    } catch (error) {
      if (this.pickerBuffer !== buffer) return
      this.pickerBuffer = undefined
      if (!this.awaitingFiles) {
        await transfer.stopTransferring()
        return
      }
      this.awaitingFiles = false
      this.onUploadPrompt?.(null)
      transfer.takeRemainingInput()
      for (const frame of buffer.takeRemainingInput()) transfer.addReceivedData(frame)
      try {
        await this.handleTransferError(transfer, error as Error, 'Upload')
      } finally {
        if (this.transfer === transfer) this.transfer = null
        await transfer.cleanup()
      }
    }
  }

  private consumeTerminalText (line: string): string | undefined {
    clearTimeout(this.bannerTimer)
    const text = this.bannerTail + line
    const visible = this.visibleTailLength
    const match = banner.exec(text)
    if (match != null) {
      const id = match[2] ?? ''
      this.remoteIsWindows = id === '1' || (id.length === 13 && id.endsWith('10'))
      if (match.index > visible) this.term?.write(text.slice(visible, match.index))
      this.bannerTail = ''
      this.visibleTailLength = 0
      return match[1]
    }
    let keep = 0
    if (!text.endsWith('\n')) {
      const start = text.lastIndexOf(marker)
      if (start >= 0 && text.length - start <= 128 && /^(?:[SRD](?::[\d.:]*)?)?\r*$/.test(text.slice(start + marker.length))) {
        keep = text.length - start
      } else {
        keep = Math.min(marker.length - 1, text.length)
        while (keep > 0 && !text.endsWith(marker.slice(0, keep))) keep--
      }
    }
    const end = text.length - keep
    if (end > visible) this.term?.write(text.slice(visible, end))
    this.bannerTail = text.slice(end)
    this.visibleTailLength = Math.max(0, visible - end)
    if (this.visibleTailLength < this.bannerTail.length) {
      // Show a prompt ending in a possible marker even if no more output arrives.
      // Keep those characters for detection if the peer finishes a delayed banner.
      this.bannerTimer = setTimeout(() => {
        this.term?.write(this.bannerTail.slice(this.visibleTailLength))
        this.visibleTailLength = this.bannerTail.length
      }, 50)
    }
    return undefined
  }

  private async recvFileConfig (transfer: TrzszTransfer): Promise<Record<string, unknown>> {
    const config = await transfer.recvConfig()
    if (config.quiet !== true) this.log('Received config:', config)
    if (config.directory === true) throw new TrzszError('Directory transfers are unavailable in this demo.')
    return config
  }

  private async handleTransferError (transfer: TrzszTransfer, error: Error, operation: string): Promise<void> {
    if (this.transfer !== transfer) return
    this.error(`${operation} error:`, error.message)
    const response = transfer.clientError(error)
    const message = `${operation} error: ${error.message}`
    if (error instanceof TrzszError && (error.isRemoteFail() || error.isRemoteExit())) {
      const remaining = transfer.takeRemainingInput()
      this.transfer = null
      this.termLog(message)
      // These bytes can be a shell prompt or the banner for another transfer.
      for (const frame of remaining) {
        if (!(frame instanceof Blob)) this.consume(frame)
      }
    }
    await response
    if (this.transfer === transfer) this.termLog(message)
  }

  /**
   * Start receive transfer (download from server)
   */
  private async startReceiveTransfer (transfer: TrzszTransfer, term: Terminal): Promise<void> {
    try {
      await transfer.sendAction(true, this.remoteIsWindows, false)
      const config = await this.recvFileConfig(transfer)
      const quiet = config.quiet === true

      let currentFile: BrowserFileWriter
      const openSaveFile: OpenSaveFile = async (_param, name) => {
        currentFile = new BrowserFileWriter(name)
        return currentFile
      }
      // File publication still runs on the verified completion callback in quiet mode.
      const saveFile = (): void => currentFile.save()
      const progress: ProgressCallback = quiet
        ? { onNum () {}, onName () {}, onSize () {}, onStep () {}, onDone: saveFile }
        : new TerminalProgress(term, this.onLog, saveFile)
      const localNames = await transfer.recvFiles(null, openSaveFile, progress)
      await transfer.clientExit('Success')

      if (!quiet) {
        this.log('Files received:', localNames)
        this.termLog('Transfer complete.')
      }
    } catch (e) {
      await this.handleTransferError(transfer, e as Error, 'Transfer')
    } finally {
      if (this.transfer === transfer) this.transfer = null
      await transfer.cleanup()
    }
  }

  /**
   * Respond to an upload request. An empty selection declines the transfer.
   */
  async sendFiles (files: File[]): Promise<void> {
    const transfer = this.transfer
    if (!this.awaitingFiles || transfer == null) return
    this.awaitingFiles = false
    this.onUploadPrompt?.(null)

    try {
      const action = transfer.sendAction(files.length > 0, this.remoteIsWindows, false)
      // Return to the shell immediately after writing the decline frame.
      if (files.length === 0) {
        this.transfer = null
        this.pickerBuffer?.stopBuffer()
        this.pickerBuffer = undefined
      }
      await action
      if (files.length === 0) {
        this.termLog('Upload cancelled.')
        return
      }
      const fileReaders = files.map((file, idx) => new BrowserFileReader(file, idx))
      const config = await this.recvFileConfig(transfer)
      if (config.overwrite === true) checkDuplicateNames(fileReaders)

      // Progress callback
      let currentFileSize = 0
      let sendStartTime = Date.now()
      let sendLastStep = 0
      let sendLastTime = sendStartTime
      const progress = {
        onNum: (num: number) => {
          const msg = `Sending ${num} file(s)...`
          this.term?.writeln(`\r\n${msg}`)
          this.termLog(msg, false)
        },
        onName: (name: string) => {
          const msg = `File: ${name}`
          this.term?.writeln(`\r\n${msg}`)
          this.termLog(msg, false)
          sendStartTime = Date.now()
          sendLastStep = 0
          sendLastTime = sendStartTime
        },
        onSize: (size: number) => {
          currentFileSize = size
          const sizeStr = this.formatSize(size)
          const msg = `Size: ${sizeStr}`
          this.term?.writeln(msg)
          this.termLog(msg, false)
        },
        onStep: (step: number) => {
          const totalSize = currentFileSize
          const percent = totalSize > 0 ? Math.round((step / totalSize) * 100) : 0

          // Calculate speed
          const now = Date.now()
          const timeDiff = now - sendLastTime
          const stepDiff = step - sendLastStep
          let speedStr = ''

          if (timeDiff > 500 && stepDiff > 0) {
            const speed = (stepDiff / timeDiff) * 1000 // bytes per second
            speedStr = ` ${this.formatSize(speed)}/s`
            sendLastStep = step
            sendLastTime = now
          }

          const doneStr = this.formatSize(step)
          const totalStr = this.formatSize(totalSize)
          const msg = `Progress: ${percent}% (${doneStr}/${totalStr})${speedStr}`
          this.term?.write(`\r${msg}`)
          this.termLog(msg, false)
        },
        onDone: () => {
          const msg = 'File sent.'
          this.term?.writeln('\r\nFile sent.')
          this.termLog(msg, false)
        }
      }

      const quiet = config.quiet === true
      const remoteNames = await transfer.sendFiles(fileReaders, quiet ? null : progress)

      // Send EXIT to signal completion
      await transfer.clientExit('Success')

      if (!quiet) {
        this.log('Files sent:', remoteNames)
        this.termLog('Upload complete.')
      }
    } catch (e) {
      await this.handleTransferError(transfer, e as Error, 'Upload')
    } finally {
      if (this.transfer === transfer) {
        this.transfer = null
        this.pickerBuffer?.stopBuffer()
        this.pickerBuffer = undefined
      }
      await transfer.cleanup()
    }
  }

  /**
   * Format file size
   */
  private formatSize (bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
  }
}
