/**
 * trzsz2: https://github.com/zxdong262/trzsz2
 * Copyright(c) 2024 Lonny Wong
 * @license MIT
 *
 * Pure protocol implementation without fs/browser dependencies.
 */

import { Md5 } from 'ts-md5'
import { TrzszBuffer } from './buffer.js'
import { escapeCharsToCodes, escapeData, unescapeData } from './escape.js'
import {
  trzszVersion,
  uint8ToStr,
  strToUtf8,
  encodeBuffer,
  decodeBuffer,
  TmuxMode,
  TrzszError,
  type TrzszFile,
  type OpenSaveFile,
  type TrzszFileReader,
  type TrzszFileWriter,
  type ProgressCallback,
  stripTmuxStatusLine
} from './comm.js'

function hasCompleteHandshake (line: string): boolean {
  const frame = /#(?:CFG|ACT|FAIL|fail|EXIT):([A-Za-z0-9+/]+={0,2})$/.exec(stripTmuxStatusLine(line))
  if (frame == null || frame[1].length % 4 !== 0) return false
  try {
    return decodeBuffer(frame[1]) != null
  } catch {
    return false
  }
}

/**
 * TrzszTransfer class for handling file transfer protocol.
 */
export class TrzszTransfer {
  private readonly buffer: TrzszBuffer = new TrzszBuffer()
  private readonly writer: (data: string | Uint8Array) => void
  private readonly isWindowsShell: boolean
  private remoteIsWindows: boolean = false
  private lastInputTime: number = 0
  private readonly openedFiles = new Set<TrzszFile>()
  private readonly closingFiles = new Map<TrzszFile, Promise<void>>()
  private readonly createdFiles = new Set<TrzszFileWriter>()
  private tmuxOutputJunk: boolean = false
  private inputUsesCRLF: boolean = false
  private cleanTimeoutInMilliseconds: number = 100
  private transferConfig: Record<string, unknown> = {}
  private stopped: boolean = false
  private maxChunkTimeInMilliseconds: number = 0
  private protocolNewline: string = '\n'

  /**
   * Create a TrzszTransfer.
   * @param writer - The output writer function.
   * @param isWindowsShell - Whether the shell is Windows.
   */
  public constructor (writer: (data: string | Uint8Array) => void, isWindowsShell: boolean = false) {
    this.writer = writer
    this.isWindowsShell = isWindowsShell
  }

  /**
   * Cleanup resources.
   */
  public async cleanup (): Promise<void> {
    if (this.closingFiles.size > 0) await Promise.allSettled(this.closingFiles.values())
    for (const file of Array.from(this.openedFiles).reverse()) {
      try {
        await this.closeFile(file, true)
      } catch (err) {
        console.warn(err)
      }
    }
  }

  private async closeFile (file: TrzszFile, abort: boolean = false): Promise<void> {
    const pending = this.closingFiles.get(file)
    if (pending != null) return await pending
    if (!this.openedFiles.delete(file)) return
    const close = (async () => {
      if (abort && file.abortFile != null) {
        await file.abortFile()
        this.createdFiles.delete(file as TrzszFileWriter)
      } else {
        await file.closeFile()
      }
    })()
    this.closingFiles.set(file, close)
    try {
      await close
    } catch (err) {
      this.openedFiles.add(file)
      throw err
    } finally {
      this.closingFiles.delete(file)
    }
  }

  private async closeDirectoryHandles (): Promise<void> {
    // Regular files close per frame. Keep directories open for their children.
    if (this.closingFiles.size > 0) await Promise.all(this.closingFiles.values())
    for (const dir of Array.from(this.openedFiles).reverse()) await this.closeFile(dir)
  }

  /**
   * Add received data to the buffer.
   * @param data - The received data.
   */
  public addReceivedData (data: string | ArrayBuffer | Uint8Array | Blob): void {
    if (!this.stopped) {
      this.buffer.addBuffer(data)
    }
    this.lastInputTime = Date.now()
  }

  /** Recover terminal output buffered after a terminal protocol frame. */
  public takeRemainingInput (): Array<string | ArrayBuffer | Uint8Array | Blob> {
    return this.buffer.takeRemainingInput()
  }

  /**
   * Stop transferring.
   */
  public async stopTransferring (): Promise<void> {
    this.cleanTimeoutInMilliseconds = Math.max(this.maxChunkTimeInMilliseconds * 2, 500)
    this.stopped = true
    this.buffer.stopBuffer()
  }

  private checkActive (): void {
    if (this.stopped) throw new TrzszError('Stopped')
  }

  /**
   * Clean input buffer.
   * @param timeoutInMilliseconds - The timeout in milliseconds.
   */
  private async cleanInput (timeoutInMilliseconds: number): Promise<void> {
    this.stopped = true
    this.buffer.drainBuffer()
    this.lastInputTime = Date.now()
    while (true) {
      const sleepTime = timeoutInMilliseconds - (Date.now() - this.lastInputTime)
      if (sleepTime <= 0) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, sleepTime))
    }
  }

  /**
   * Send a line.
   * @param typ - The type.
   * @param buf - The buffer.
   */
  private async sendLine (typ: string, buf: string): Promise<void> {
    // The error handshake must still be able to write its final control frame.
    if (typ !== 'FAIL' && typ !== 'fail' && typ !== 'EXIT') this.checkActive()
    this.writer(`#${typ}:${buf}${this.protocolNewline}`)
  }

  /**
   * Receive a line.
   * @param expectType - The expected type.
   * @param mayHasJunk - Whether there may be junk.
   */
  private async recvLine (expectType: string, mayHasJunk: boolean = false): Promise<string> {
    this.checkActive()

    if (this.isWindowsShell || this.remoteIsWindows) {
      let line = await this.buffer.readLineOnWindows()
      const idx = line.lastIndexOf('#' + expectType + ':')
      if (idx >= 0) {
        line = line.substring(idx)
      } else {
        const idx = line.lastIndexOf('#')
        if (idx > 0) {
          line = line.substring(idx)
        }
      }
      return line
    }

    let line = await this.buffer.readLine()
    this.checkActive()

    if (this.tmuxOutputJunk || mayHasJunk) {
      while (line.endsWith('\r')) {
        // A tmux continuation contributes one CR in addition to any transport CR.
        const wrappedCRLF = line.endsWith('\r\r')
        line = line.slice(0, wrappedCRLF ? -2 : -1)
        if (!wrappedCRLF && (this.inputUsesCRLF || (mayHasJunk && hasCompleteHandshake(line)))) {
          this.inputUsesCRLF = true
          break
        }
        this.checkActive()
        line += await this.buffer.readLine()
      }
      const idx = line.lastIndexOf('#' + expectType + ':')
      if (idx >= 0) {
        line = line.substring(idx)
      } else {
        const idx = line.lastIndexOf('#')
        if (idx > 0) {
          line = line.substring(idx)
        }
      }
      line = stripTmuxStatusLine(line)
    } else if (line.endsWith('\r')) {
      line = line.slice(0, -1)
    }

    return line
  }

  /**
   * Receive and check a line.
   * @param expectType - The expected type.
   * @param mayHasJunk - Whether there may be junk.
   */
  private async recvCheck (expectType: string, mayHasJunk: boolean = false): Promise<string> {
    const line = await this.recvLine(expectType, mayHasJunk)
    this.checkActive()
    const idx = line.indexOf(':')
    if (idx < 1 || line[0] !== '#') {
      throw new TrzszError(encodeBuffer(line), 'colon', true)
    }
    const typ = line.substring(1, idx)
    const buf = line.substring(idx + 1)
    if (typ !== expectType) {
      throw new TrzszError(buf, typ, true)
    }
    return buf
  }

  /**
   * Send an integer.
   * @param typ - The type.
   * @param val - The value.
   */
  private async sendInteger (typ: string, val: number): Promise<void> {
    await this.sendLine(typ, val.toString())
  }

  /**
   * Receive an integer.
   * @param typ - The type.
   * @param mayHasJunk - Whether there may be junk.
   */
  private async recvInteger (typ: string, mayHasJunk: boolean = false): Promise<number> {
    const buf = await this.recvCheck(typ, mayHasJunk)
    const value = Number(buf)
    if (!/^-?\d+$/.test(buf) || !Number.isSafeInteger(value) || (value < 0 && typ !== 'SUCC')) {
      throw new TrzszError(`Invalid ${typ} integer: ${buf}`)
    }
    return value
  }

  /**
   * Check an integer.
   * @param expect - The expected value.
   */
  private async checkInteger (expect: number): Promise<void> {
    const result = await this.recvInteger('SUCC')
    if (result !== expect) {
      throw new TrzszError(`Integer check [${result}] <> [${expect}]`, null, true)
    }
  }

  /**
   * Send a string.
   * @param typ - The type.
   * @param str - The string.
   */
  private async sendString (typ: string, str: string): Promise<void> {
    await this.sendLine(typ, encodeBuffer(strToUtf8(str)))
  }

  /**
   * Receive a string.
   * @param typ - The type.
   * @param mayHasJunk - Whether there may be junk.
   */
  private async recvString (typ: string, mayHasJunk: boolean = false): Promise<string> {
    const buf = await this.recvCheck(typ, mayHasJunk)
    return await uint8ToStr(decodeBuffer(buf), 'utf8')
  }

  /**
   * Check a string.
   * @param expect - The expected string.
   */
  protected async checkString (expect: string): Promise<void> {
    const result = await this.recvString('SUCC')
    if (result !== expect) {
      throw new TrzszError(`String check [${result}] <> [${expect}]`, null, true)
    }
  }

  /**
   * Send binary data.
   * @param typ - The type.
   * @param buf - The buffer.
   */
  private async sendBinary (typ: string, buf: Uint8Array): Promise<void> {
    await this.sendLine(typ, encodeBuffer(buf))
  }

  /**
   * Receive binary data.
   * @param typ - The type.
   * @param mayHasJunk - Whether there may be junk.
   */
  private async recvBinary (typ: string, mayHasJunk: boolean = false): Promise<Uint8Array> {
    const buf = await this.recvCheck(typ, mayHasJunk)
    return decodeBuffer(buf)
  }

  /**
   * Check binary data.
   * @param expect - The expected buffer.
   */
  private async checkBinary (expect: Uint8Array): Promise<void> {
    const result = await this.recvBinary('SUCC')
    if (result.length !== expect.length) {
      throw new TrzszError(
        `Binary length check [${result.length}] <> [${expect.length}]`,
        null,
        true
      )
    }
    for (let i = 0; i < result.length; i++) {
      if (result[i] !== expect[i]) {
        throw new TrzszError(`Binary check [${result[i]}] <> [${expect[i]}]`, null, true)
      }
    }
  }

  /**
   * Send data.
   * @param data - The data.
   * @param binary - Whether to use binary mode.
   * @param escapeCodes - The escape codes.
   */
  private async sendData (
    data: Uint8Array,
    binary: boolean,
    escapeCodes: number[][]
  ): Promise<void> {
    if (!binary) {
      await this.sendBinary('DATA', data)
      return
    }

    const buf = escapeData(data, escapeCodes)
    this.writer(`#DATA:${buf.length}\n`)
    this.checkActive()
    this.writer(buf)
  }

  /**
   * Receive data.
   * @param binary - Whether to use binary mode.
   * @param escapeCodes - The escape codes.
   * @param timeoutInMilliseconds - The timeout in milliseconds.
   */
  private async recvData (
    binary: boolean,
    escapeCodes: number[][],
    timeoutInMilliseconds: number,
    remaining: number
  ): Promise<Uint8Array> {
    const receive = async (): Promise<Uint8Array> => {
      if (!binary) return await this.recvBinary('DATA')
      const size = await this.recvInteger('DATA')
      if (this.stopped) throw new TrzszError('Stopped')
      if (size === 0 || size > remaining * (escapeCodes.length > 0 ? 2 : 1)) {
        throw new TrzszError('Invalid binary chunk length')
      }
      return unescapeData(await this.buffer.readBinary(size), escapeCodes)
    }
    if (timeoutInMilliseconds <= 0) return await receive()

    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        this.cleanTimeoutInMilliseconds = 3000
        this.stopped = true
        this.buffer.stopBuffer()
        reject(new TrzszError('Receive data timeout'))
      }, timeoutInMilliseconds)
    })
    try {
      return await Promise.race([receive(), timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Send action.
   * @param confirm - Whether to confirm.
   * @param remoteIsWindows - Whether the remote is Windows.
   * @param supportDirectory - Whether this client can handle directory transfers.
   */
  public async sendAction (confirm: boolean, remoteIsWindows: boolean, supportDirectory: boolean = true): Promise<void> {
    const action: Record<string, unknown> = {
      lang: 'js',
      confirm,
      version: trzszVersion,
      support_dir: supportDirectory
    }
    if (this.isWindowsShell || remoteIsWindows) {
      action.binary = false
      action.newline = '!\n'
    }
    if (remoteIsWindows) {
      this.remoteIsWindows = true
      this.protocolNewline = '!\n'
    }
    await this.sendString('ACT', JSON.stringify(action))
  }

  /**
   * Receive action.
   */
  public async recvAction (): Promise<Record<string, unknown>> {
    const buf = await this.recvString('ACT', true)
    const action = JSON.parse(buf)
    const newline = (action as Record<string, unknown>).newline as string | undefined
    if (typeof newline === 'string' && newline.length > 0) {
      this.protocolNewline = newline
    }
    return action
  }

  /**
   * Send config.
   * @param args - The config arguments.
   * @param escapeChars - The escape characters.
   * @param tmuxMode - The tmux mode.
   * @param tmuxPaneWidth - The tmux pane width.
   */
  public async sendConfig (
    args: Record<string, unknown>,
    escapeChars: string[][],
    tmuxMode: number,
    tmuxPaneWidth: number
  ): Promise<void> {
    const config: Record<string, unknown> = { lang: 'js' }
    if ((args).quiet === true) {
      config.quiet = true
    }
    if ((args).binary === true) {
      config.binary = true
      config.escape_chars = escapeChars
    }
    if ((args).directory === true) {
      config.directory = true
    }
    if (typeof (args).bufsize === 'number') {
      config.bufsize = (args).bufsize
    }
    if (typeof (args).timeout === 'number') {
      config.timeout = (args).timeout
    }
    if ((args).overwrite === true) {
      config.overwrite = true
    }
    if (tmuxMode === TmuxMode.TmuxNormalMode) {
      config.tmux_output_junk = true
    }
    if (tmuxPaneWidth > 0) {
      config.tmux_pane_width = tmuxPaneWidth
    }
    if ((args).mtime === true) {
      config.mtime = true
    }
    let jsonStr = JSON.stringify(config)
    jsonStr = jsonStr.replace(/[\u007F-\uFFFF]/g, function (chr) {
      return '\\u' + ('0000' + chr.charCodeAt(0).toString(16)).slice(-4)
    })
    this.transferConfig = config
    await this.sendString('CFG', jsonStr)
  }

  /**
   * Receive config.
   */
  public async recvConfig (): Promise<Record<string, unknown>> {
    const buf = await this.recvString('CFG', true)
    this.transferConfig = JSON.parse(buf)
    this.tmuxOutputJunk = this.transferConfig.tmux_output_junk === true
    return this.transferConfig
  }

  /**
   * Send client exit.
   * @param msg - The message.
   */
  public async clientExit (msg: string): Promise<void> {
    await this.sendString('EXIT', msg)
  }

  /**
   * Receive exit.
   */
  public async recvExit (): Promise<string> {
    return await this.recvString('EXIT')
  }

  /**
   * Delete created files.
   */
  private async deleteCreatedFiles (): Promise<string[]> {
    const deletionMessages: string[] = []
    for (const file of Array.from(this.createdFiles).reverse()) {
      try {
        await this.closeFile(file, true)
        if (!this.createdFiles.has(file)) continue
        const path = await file.deleteFile()
        this.createdFiles.delete(file)
        if (typeof path === 'string' && path.length > 0) deletionMessages.push(path)
      } catch (err) {
        // Keep failed entries available for retry and continue with independent paths.
        deletionMessages.push(`Failed to delete ${file.getFileName()}: ${String(err)}`)
      }
    }
    return deletionMessages
  }

  /**
   * Handle client error.
   * @param err - The error.
   */
  public async clientError (err: Error): Promise<void> {
    const errMsg = TrzszError.getErrorMessage(err)
    let trace = true
    if (err instanceof TrzszError) {
      trace = err.isTraceBack()
      if (err.isRemoteExit() || err.isRemoteFail()) {
        this.stopped = true
        this.buffer.stopBuffer()
        if (trace && err.isRemoteFail()) console.log(errMsg)
        return
      }
    }

    await this.cleanInput(this.cleanTimeoutInMilliseconds)
    await this.sendString(trace ? 'FAIL' : 'fail', errMsg)
    if (trace) {
      console.log(errMsg)
    }
  }

  /**
   * Handle server error.
   * @param err - The error.
   */
  public async serverError (err: Error): Promise<void> {
    await this.cleanInput(this.cleanTimeoutInMilliseconds)

    const errMsg = TrzszError.getErrorMessage(err)
    let trace = true
    if (err instanceof TrzszError) {
      if (err.isStopAndDelete()) {
        const deletionMessages = await this.deleteCreatedFiles()
        if (deletionMessages.length > 0) {
          await this.serverExit([err.message + ':'].concat(deletionMessages).join('\r\n- '))
          return
        }
      }
      trace = err.isTraceBack()
      if (err.isRemoteExit() || err.isRemoteFail()) {
        await this.serverExit(errMsg)
        return
      }
    }

    await this.sendString(trace ? 'FAIL' : 'fail', errMsg)
    await this.serverExit(errMsg)
  }

  /**
   * Server exit - to be implemented by subclass or user.
   * @param msg - The message.
   */
  public async serverExit (_msg: string): Promise<void> {
    // Base implementation does nothing
    // Subclasses or users should override this
  }

  /**
   * Send file number.
   * @param num - The number of files.
   * @param progressCallback - The progress callback.
   */
  private async sendFileNum (num: number, progressCallback: ProgressCallback | null): Promise<void> {
    await this.sendInteger('NUM', num)
    await this.checkInteger(num)
    if (progressCallback != null) {
      progressCallback.onNum(num)
    }
  }

  /**
   * Send file name.
   * @param file - The file reader.
   * @param directory - Whether it's a directory.
   * @param progressCallback - The progress callback.
   */
  private async sendFileName (
    file: TrzszFileReader,
    directory: boolean,
    progressCallback: ProgressCallback | null
  ): Promise<string> {
    const relPath = file.getRelPath()
    const fileName = relPath[relPath.length - 1]
    if (directory) {
      const jsonName = {
        path_id: file.getPathId(),
        path_name: relPath,
        is_dir: file.isDir()
      }
      await this.sendString('NAME', JSON.stringify(jsonName))
    } else {
      await this.sendString('NAME', fileName)
    }
    const remoteName = await this.recvString('SUCC')
    if (progressCallback != null) {
      progressCallback.onName(fileName)
    }
    return remoteName
  }

  /**
   * Send file size.
   * @param size - The file size.
   * @param progressCallback - The progress callback.
   */
  private async sendFileSize (
    size: number,
    progressCallback: ProgressCallback | null
  ): Promise<void> {
    await this.sendInteger('SIZE', size)
    await this.checkInteger(size)
    if (progressCallback != null) {
      progressCallback.onSize(size)
    }
  }

  /**
   * Send file data.
   * @param file - The file reader.
   * @param size - The file size.
   * @param binary - Whether to use binary mode.
   * @param escapeCodes - The escape codes.
   * @param maxBufSize - The maximum buffer size.
   * @param progressCallback - The progress callback.
   */
  private async sendFileData (
    file: TrzszFileReader,
    size: number,
    binary: boolean,
    escapeCodes: number[][],
    maxBufSize: number,
    progressCallback: ProgressCallback | null
  ): Promise<Uint8Array> {
    let step = 0
    if (progressCallback != null) {
      progressCallback.onStep(step)
    }
    const initialBufSize = Math.min(1024, maxBufSize)
    let bufSize = initialBufSize
    let buffer = new ArrayBuffer(bufSize)
    const md5 = new Md5()
    while (step < size) {
      const beginTime = Date.now()
      const data = await file.readFile(buffer)
      this.checkActive()
      const length = data.length
      if (length === 0 || length > size - step) {
        throw new TrzszError('File read does not match advertised size')
      }
      // A binary transport may transfer ownership of the chunk to a worker.
      md5.appendByteArray(data)
      await this.sendData(data, binary, escapeCodes)
      await this.checkInteger(length)
      step += length
      if (progressCallback != null) {
        progressCallback.onStep(step)
      }
      const chunkTime = Date.now() - beginTime
      if (length === bufSize && chunkTime < 500 && bufSize < maxBufSize) {
        bufSize = Math.min(bufSize * 2, maxBufSize)
      } else if (chunkTime >= 2000 && bufSize > initialBufSize) {
        bufSize = initialBufSize
      }
      if (step < size && buffer.byteLength !== bufSize) {
        buffer = new ArrayBuffer(bufSize)
      }
      if (chunkTime > this.maxChunkTimeInMilliseconds) {
        this.maxChunkTimeInMilliseconds = chunkTime
      }
    }
    return new Uint8Array((md5.end(true) as Int32Array).buffer)
  }

  /**
   * Send file MD5.
   * @param digest - The MD5 digest.
   */
  private async sendFileMD5 (digest: Uint8Array): Promise<void> {
    await this.sendBinary('MD5', digest)
    await this.checkBinary(digest)
  }

  /**
   * Send file mtime.
   * @param mtime - The modification time in milliseconds.
   */
  private async sendFileMtime (mtime: number): Promise<void> {
    const milliseconds = Math.trunc(mtime)
    if (!Number.isSafeInteger(milliseconds)) throw new TrzszError('Invalid file modification time')
    await this.sendInteger('MTIME', milliseconds)
    await this.checkInteger(milliseconds)
  }

  /**
   * Send files.
   * @param files - The file readers.
   * @param progressCallback - The progress callback.
   */
  public async sendFiles (
    files: TrzszFileReader[],
    progressCallback: ProgressCallback | null
  ): Promise<string[]> {
    for (const file of files) this.openedFiles.add(file)

    const binary = this.transferConfig.binary === true
    const directory = this.transferConfig.directory === true
    if (!directory && files.some(file => file.isDir())) {
      throw new TrzszError('Directory transfer was not negotiated')
    }
    const bufsizeVal = this.transferConfig.bufsize as number | undefined
    const maxBufSize = typeof bufsizeVal === 'number' && Number.isSafeInteger(bufsizeVal) && bufsizeVal > 0
      ? bufsizeVal
      : 10 * 1024 * 1024
    const escapeCodes = Array.isArray(this.transferConfig.escape_chars)
      ? escapeCharsToCodes(this.transferConfig.escape_chars as string[][])
      : []

    await this.sendFileNum(files.length, progressCallback)

    const remoteNames = new Set<string>()
    for (const file of files) {
      const remoteName = await this.sendFileName(file, directory, progressCallback)

      remoteNames.add(remoteName)

      if (file.isDir()) {
        continue
      }

      const size = file.getSize()
      if (!Number.isSafeInteger(size) || size < 0) throw new TrzszError('Invalid file size')
      await this.sendFileSize(size, progressCallback)

      const digest = await this.sendFileData(file, size, binary, escapeCodes, maxBufSize, progressCallback)
      const mtime = this.transferConfig.mtime === true ? (file.getMtime?.() ?? 0) : undefined
      await this.closeFile(file)

      await this.sendFileMD5(digest)
      if (mtime !== undefined) await this.sendFileMtime(mtime)
      progressCallback?.onDone()
    }

    await this.closeDirectoryHandles()
    return Array.from(remoteNames)
  }

  /**
   * Receive file number.
   * @param progressCallback - The progress callback.
   */
  private async recvFileNum (progressCallback: ProgressCallback | null): Promise<number> {
    const num = await this.recvInteger('NUM')
    await this.sendInteger('SUCC', num)
    if (progressCallback != null) {
      progressCallback.onNum(num)
    }
    return num
  }

  /**
   * Receive file name.
   * @param saveParam - The save parameter.
   * @param openSaveFile - The open save file function.
   * @param directory - Whether it's a directory.
   * @param overwrite - Whether to overwrite.
   * @param progressCallback - The progress callback.
   */
  private async recvFileName (
    saveParam: unknown,
    openSaveFile: OpenSaveFile,
    directory: boolean,
    overwrite: boolean,
    progressCallback: ProgressCallback | null
  ): Promise<TrzszFileWriter> {
    const fileName = await this.recvString('NAME')
    this.checkActive()
    const file = await openSaveFile(saveParam, fileName, directory, overwrite)
    this.createdFiles.add(file)
    this.openedFiles.add(file)
    // An async open can finish after the caller has already stopped and cleaned up.
    if (this.stopped) {
      await this.closeFile(file, true)
      throw new TrzszError('Stopped')
    }
    await this.sendString('SUCC', file.getLocalName())
    if (progressCallback != null) {
      progressCallback.onName(file.getFileName())
    }
    return file
  }

  /**
   * Receive file size.
   * @param progressCallback - The progress callback.
   */
  private async recvFileSize (progressCallback: ProgressCallback | null): Promise<number> {
    const fileSize = await this.recvInteger('SIZE')
    await this.sendInteger('SUCC', fileSize)
    if (progressCallback != null) {
      progressCallback.onSize(fileSize)
    }
    return fileSize
  }

  /**
   * Receive file data.
   * @param file - The file writer.
   * @param size - The file size.
   * @param binary - Whether to use binary mode.
   * @param escapeCodes - The escape codes.
   * @param timeoutInMilliseconds - The timeout in milliseconds.
   * @param progressCallback - The progress callback.
   */
  private async recvFileData (
    file: TrzszFileWriter,
    size: number,
    binary: boolean,
    escapeCodes: number[][],
    timeoutInMilliseconds: number,
    progressCallback: ProgressCallback | null
  ): Promise<Uint8Array> {
    let step = 0
    if (progressCallback != null) {
      progressCallback.onStep(step)
    }
    const md5 = new Md5()
    while (step < size) {
      const beginTime = Date.now()
      const data = await this.recvData(binary, escapeCodes, timeoutInMilliseconds, size - step)
      this.checkActive()
      const length = data.length
      if (length === 0 || length > size - step) {
        throw new TrzszError('Received chunk does not match advertised size')
      }
      // The writer may take ownership of its buffer. Keep data for the checksum.
      await file.writeFile(new Uint8Array(data))
      this.checkActive()
      step += length
      if (progressCallback != null) {
        progressCallback.onStep(step)
      }
      await this.sendInteger('SUCC', length)
      // The sender can prepare the next chunk while we hash this one.
      md5.appendByteArray(data)
      const chunkTime = Date.now() - beginTime
      if (chunkTime > this.maxChunkTimeInMilliseconds) {
        this.maxChunkTimeInMilliseconds = chunkTime
      }
    }
    return new Uint8Array((md5.end(true) as Int32Array).buffer)
  }

  /**
   * Receive file MD5.
   * @param digest - The MD5 digest.
   */
  private async verifyFileMD5 (digest: Uint8Array): Promise<void> {
    const expectDigest = await this.recvBinary('MD5')
    if (digest.length !== expectDigest.length) {
      throw new TrzszError('Check MD5 failed')
    }
    for (let j = 0; j < digest.length; j++) {
      if (digest[j] !== expectDigest[j]) {
        throw new TrzszError('Check MD5 failed')
      }
    }
  }

  /**
   * Receive file mtime.
   * @param file - Apply the timestamp before acknowledging it to the sender.
   */
  private async recvFileMtime (file: TrzszFileWriter): Promise<void> {
    // Earlier JS senders sent fs.Stats.mtimeMs verbatim and expect that value back.
    const text = await this.recvCheck('MTIME')
    const mtime = Number(text)
    if (!/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(text) || !Number.isSafeInteger(Math.trunc(mtime))) {
      throw new TrzszError('Invalid file modification time')
    }
    if (file.setMtimeBeforeClose != null) {
      if (mtime !== 0) await file.setMtimeBeforeClose(mtime)
      await this.closeFile(file)
    } else if (mtime !== 0) {
      await file.setMtime?.(mtime)
    }
    await this.sendInteger('SUCC', mtime)
  }

  /**
   * Receive files.
   * @param saveParam - The save parameter.
   * @param openSaveFile - The open save file function.
   * @param progressCallback - The progress callback.
   */
  public async recvFiles (
    saveParam: unknown,
    openSaveFile: OpenSaveFile,
    progressCallback: ProgressCallback | null
  ): Promise<string[]> {
    const binary = this.transferConfig.binary === true
    const directory = this.transferConfig.directory === true
    const overwrite = this.transferConfig.overwrite === true
    const timeoutVal = this.transferConfig.timeout as number | undefined
    const timeoutInMilliseconds = typeof timeoutVal === 'number' ? timeoutVal * 1000 : 100000
    const escapeCodes = Array.isArray(this.transferConfig.escape_chars)
      ? escapeCharsToCodes(this.transferConfig.escape_chars as string[][])
      : []

    const num = await this.recvFileNum(progressCallback)

    const localNames = new Set<string>()
    for (let i = 0; i < num; i++) {
      const file = await this.recvFileName(
        saveParam,
        openSaveFile,
        directory,
        overwrite,
        progressCallback
      )

      localNames.add(file.getLocalName())

      if (file.isDir()) {
        continue
      }

      const size = await this.recvFileSize(progressCallback)

      const digest = await this.recvFileData(
        file,
        size,
        binary,
        escapeCodes,
        timeoutInMilliseconds,
        progressCallback
      )
      const hasMtime = this.transferConfig.mtime === true
      await this.verifyFileMD5(digest)
      if (!hasMtime || file.setMtimeBeforeClose == null) await this.closeFile(file)
      await this.sendBinary('SUCC', digest)
      if (hasMtime) await this.recvFileMtime(file)
      progressCallback?.onDone()
    }

    await this.closeDirectoryHandles()
    return Array.from(localNames)
  }
}
