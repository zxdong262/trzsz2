/**
 * trzsz2: https://github.com/zxdong262/trzsz2
 * Copyright(c) 2024 Lonny Wong
 * @license MIT
 *
 * Pure protocol implementation without fs/browser dependencies.
 */

import Pako from 'pako'

/**
 * trzsz version
 */
export const trzszVersion = '2.0.0'

/**
 * Convert a string to Uint8Array.
 * @param {string} str - The input string.
 * @return {Uint8Array} The resulting Uint8Array.
 */
export function strToUint8 (str: string): Uint8Array {
  return Uint8Array.from(str, (v) => v.charCodeAt(0))
}

/**
 * Convert a string to Uint8Array using UTF-8 encoding.
 * @param {string} str - The input string.
 * @return {Uint8Array} The resulting UTF-8 encoded Uint8Array.
 */
export function strToUtf8 (str: string): Uint8Array {
  return new TextEncoder().encode(str)
}

/**
 * Convert a Uint8Array to string.
 * @param {Uint8Array} buf - The input buffer.
 * @param {string} encoding - The encoding to use.
 * @return {Promise<string>} The resulting string.
 */
export async function uint8ToStr (buf: Uint8Array, encoding: string = 'binary'): Promise<string> {
  if (typeof Buffer === 'function') {
    return Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength).toString(encoding as BufferEncoding)
  }
  if (encoding !== 'binary') return new TextDecoder(encoding, { ignoreBOM: true }).decode(buf)
  return binaryString(buf)
}

// Limit the argument count even for multi-megabyte protocol lines.
function binaryString (bytes: Uint8Array): string {
  let result = ''
  for (let offset = 0; offset < bytes.length; offset += 0x4000) {
    result += String.fromCharCode(...bytes.subarray(offset, offset + 0x4000))
  }
  return result
}

/**
 * Convert a string to ArrayBuffer.
 * @param {string} str - The input string.
 * @return {ArrayBuffer} The resulting ArrayBuffer.
 */
export function strToArrBuf (str: string): ArrayBuffer {
  const arr = strToUint8(str)
  // Create a new ArrayBuffer copy to avoid SharedArrayBuffer issues
  const buffer = new ArrayBuffer(arr.byteLength)
  new Uint8Array(buffer).set(arr)
  return buffer
}

const _hasBuffer = typeof Buffer === 'function'

// Lazy load Node.js zlib module
let _nodeZlib: typeof import('zlib') | null | undefined

/**
 * Get Node.js zlib module if available.
 * @return {typeof import('zlib') | null} The zlib module or null if not available.
 */
function getNodeZlib (): typeof import('zlib') | null {
  if (_nodeZlib === undefined) {
    try {
      // Recent Node versions expose built-ins to both ESM and CommonJS.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      _nodeZlib = typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function'
        ? process.getBuiltinModule('zlib')
        : require('zlib')
    } catch {
      _nodeZlib = null
    }
  }
  return _nodeZlib ?? null
}

/**
 * Encode Uint8Array to base64 string using native functions.
 * @param {Uint8Array} buffer - The input buffer.
 * @return {string} The base64 encoded string.
 */
function uint8ToBase64 (buffer: Uint8Array): string {
  if (_hasBuffer) {
    return Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength).toString('base64')
  }
  return btoa(binaryString(buffer))
}

/**
 * Decode base64 string to Uint8Array using native functions.
 * @param {string} base64 - The base64 encoded string.
 * @return {Uint8Array} The decoded buffer.
 */
function base64ToUint8 (base64: string): Uint8Array {
  if (_hasBuffer) {
    return Buffer.from(base64, 'base64')
  }
  // Browser: use atob and convert to Uint8Array
  const binary = atob(base64)
  const buffer = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    buffer[i] = binary.charCodeAt(i)
  }
  return buffer
}

/**
 * Compress data using deflate algorithm.
 * Uses Node.js native zlib in Node.js, pako in browser.
 * @param {string | Uint8Array} data - The data to compress.
 * @return {Uint8Array} The compressed data.
 */
function deflate (data: string | Uint8Array): Uint8Array {
  const input = typeof data === 'string' ? strToUint8(data) : data

  // Try Node.js native zlib first
  const zlib = getNodeZlib()
  if (zlib != null) {
    return zlib.deflateSync(input)
  }

  // Fall back to pako for browser
  return Pako.deflate(input)
}

/**
 * Decompress data using inflate algorithm.
 * Uses Node.js native zlib in Node.js, pako in browser.
 * @param {Uint8Array} data - The compressed data.
 * @return {Uint8Array} The decompressed data.
 */
function inflate (data: Uint8Array): Uint8Array {
  // Try Node.js native zlib first
  const zlib = getNodeZlib()
  if (zlib != null) {
    const result = zlib.inflateSync(data)
    if (result.byteLength === result.buffer.byteLength) return new Uint8Array(result.buffer)
    // Public callers may consume the whole backing buffer.
    return new Uint8Array(result)
  }

  // Fall back to pako for browser
  return Pako.inflate(data)
}

/**
 * Encode a buffer (compress and base64).
 * @param {string | Uint8Array} buf - The input buffer.
 * @return {string} The encoded string.
 */
export function encodeBuffer (buf: string | Uint8Array): string {
  const buffer = deflate(buf)
  return uint8ToBase64(buffer)
}

/**
 * Decode a buffer (base64 and decompress).
 * @param {string} buf - The encoded string.
 * @return {Uint8Array} The decoded buffer.
 */
export function decodeBuffer (buf: string): Uint8Array {
  const buffer = base64ToUint8(buf)
  return inflate(buffer)
}

/**
 * Custom error class for trzsz operations.
 */
export class TrzszError extends Error {
  private readonly type: string | null
  private readonly trace: boolean

  constructor (message: string, type: string | null = null, trace: boolean = false) {
    if (type === 'fail' || type === 'FAIL' || type === 'EXIT') {
      try {
        message = new TextDecoder().decode(decodeBuffer(message))
      } catch {
        message = `decode [${message}] error`
      }
    } else if (type !== null) {
      message = `[TrzszError] ${type}: ${message}`
    }

    super(message)
    Object.setPrototypeOf(this, TrzszError.prototype)
    if (typeof Error.captureStackTrace === 'function') {
      Error.captureStackTrace(this, TrzszError)
    }

    this.name = 'TrzszError'
    this.type = type
    this.trace = trace
  }

  /**
   * Check if the error should include traceback.
   * @return {boolean} True if traceback should be included.
   */
  public isTraceBack (): boolean {
    if (this.type === 'fail' || this.type === 'EXIT') {
      return false
    }
    return this.trace
  }

  /**
   * Check if the error is a remote exit.
   * @return {boolean} True if remote exit.
   */
  public isRemoteExit (): boolean {
    return this.type === 'EXIT'
  }

  /**
   * Check if the error is a remote failure.
   * @return {boolean} True if remote failure.
   */
  public isRemoteFail (): boolean {
    return this.type === 'fail' || this.type === 'FAIL'
  }

  /**
   * Check if the error indicates stop and delete.
   * @return {boolean} True if stop and delete.
   */
  public isStopAndDelete (): boolean {
    if (this.type !== 'fail') {
      return false
    }
    return this.message === 'Stopped and deleted'
  }

  /**
   * Get the error message.
   * @param {Error} err - The error object.
   * @return {string} The error message.
   */
  public static getErrorMessage (err: Error): string {
    if (err instanceof TrzszError && !err.isTraceBack()) {
      return err.message
    }
    if (typeof err.stack === 'string' && err.stack.length > 0) {
      return err.stack.replace('TrzszError: ', '')
    }
    return err.toString()
  }
}

/**
 * Interface for trzsz file operations.
 */
export interface TrzszFile {
  closeFile: () => void | Promise<void>
  /** Release unfinished work without publishing it, e.g. remove a staging file. */
  abortFile?: () => void | Promise<void>
}

/**
 * Interface for trzsz file reader.
 */
export interface TrzszFileReader extends TrzszFile {
  getPathId: () => number
  getRelPath: () => string[]
  isDir: () => boolean
  getSize: () => number
  getMtime?: () => number
  readFile: (buf: ArrayBuffer) => Promise<Uint8Array>
}

/**
 * Interface for trzsz file writer.
 */
export interface TrzszFileWriter extends TrzszFile {
  getFileName: () => string
  getLocalName: () => string
  isDir: () => boolean
  writeFile: (buf: Uint8Array) => Promise<void>
  /** Set the timestamp on the final path after closeFile has committed it. */
  setMtime?: (mtime: number) => unknown
  /** Use this hook instead of setMtime when the timestamp requires an open handle. */
  setMtimeBeforeClose?: (mtime: number) => unknown
  deleteFile: () => Promise<string>
}

/**
 * Type for opening save file.
 */
export type OpenSaveFile = (
  saveParam: any,
  fileName: string,
  directory: boolean,
  overwrite: boolean,
) => Promise<TrzszFileWriter>

/**
 * Interface for progress callback.
 */
export interface ProgressCallback {
  onNum: (num: number) => void
  onName: (name: string) => void
  onSize: (size: number) => void
  onStep: (step: number) => void
  onDone: () => void
}

/**
 * Check for duplicate file names.
 * @param {TrzszFileReader[]} files - The files to check.
 */
export function checkDuplicateNames (files: TrzszFileReader[]): void {
  const names = new Set<string>()
  for (const file of files) {
    const path = file.getRelPath().join('/')
    if (names.has(path)) {
      throw new TrzszError(`Duplicate name: ${path}`)
    }
    names.add(path)
  }
}

/**
 * Check if an array contains only elements of a specific type.
 * @param {any} arr - The array to check.
 * @param {string} type - The type to check for.
 * @return {boolean} True if all elements are of the specified type.
 */
export function isArrayOfType (arr: any, type: string): boolean {
  if (!Array.isArray(arr)) {
    return false
  }
  for (const a of arr) {
    switch (type) {
      case 'string':
        if (typeof a !== 'string') return false
        break
      case 'number':
        if (typeof a !== 'number') return false
        break
      case 'boolean':
        if (typeof a !== 'boolean') return false
        break
      case 'object':
        if (typeof a !== 'object') return false
        break
      case 'function':
        if (typeof a !== 'function') return false
        break
      case 'undefined':
        if (typeof a !== 'undefined') return false
        break
      default:
        return false
    }
  }
  return true
}

/**
 * Check if a character is a VT100 end character.
 * @param {number} c - The character code.
 * @return {boolean} True if it's a VT100 end character.
 */
export function isVT100End (c: number): boolean {
  if (c >= 0x61 && c <= 0x7a) {
    // 'a' <= c && c <= 'z'
    return true
  }
  if (c >= 0x41 && c <= 0x5a) {
    // 'A' <= c && c <= 'Z'
    return true
  }
  return false
}

/**
 * Strip VT100 escape sequences from server output.
 * @param {string | ArrayBuffer | Uint8Array | Blob} output - The server output.
 * @return {string | ArrayBuffer | Uint8Array | Blob} The stripped output.
 */
export function stripServerOutput (output: string | ArrayBuffer | Uint8Array | Blob): string | ArrayBuffer | Uint8Array | Blob {
  const input = output instanceof ArrayBuffer ? new Uint8Array(output) : output
  if (typeof input !== 'string' && !(input instanceof Uint8Array)) return output
  const buf = typeof input === 'string' ? new Uint16Array(input.length) : new Uint8Array(input.length)
  let skipVT100 = false
  let idx = 0
  for (let i = 0; i < input.length; i++) {
    const c = typeof input === 'string' ? input.charCodeAt(i) : input[i]
    if (skipVT100) {
      if (isVT100End(c)) {
        skipVT100 = false
      }
    } else if (c === 0x1b) {
      skipVT100 = true
    } else {
      buf[idx++] = c
    }
  }
  while (idx > 0) {
    const c = buf[idx - 1]
    if (c !== 0x0d && c !== 0x0a) {
      // not \r\n
      break
    }
    idx--
  }
  const result = buf.subarray(0, idx)
  if (result.length > 100) {
    return output
  }
  return String.fromCharCode.apply(null, Array.from(result))
}

/**
 * Tmux mode constants.
 */
export const TmuxMode = {
  NoTmux: 0,
  TmuxNormalMode: 1,
  TmuxControlMode: 2
} as const

export type TmuxModeType = (typeof TmuxMode)[keyof typeof TmuxMode]

/**
 * Format saved files message.
 * @param {string[]} fileNames - The file names.
 * @param {string} destPath - The destination path.
 * @return {string} The formatted message.
 */
export function formatSavedFiles (fileNames: string[], destPath: string): string {
  let msg = `Saved ${fileNames.length} ${fileNames.length > 1 ? 'files/directories' : 'file/directory'}`
  if (destPath.length > 0) {
    msg += ` to ${destPath}`
  }
  return [msg].concat(fileNames).join('\r\n- ')
}

/**
 * Strip tmux status line from buffer.
 * @param {string} buf - The input buffer.
 * @return {string} The stripped buffer.
 */
export function stripTmuxStatusLine (buf: string): string {
  while (true) {
    const beginIdx = buf.indexOf('\x1bP=')
    if (beginIdx < 0) {
      return buf
    }
    let bufIdx = beginIdx + 3
    const midIdx = buf.substring(bufIdx).indexOf('\x1bP=')
    if (midIdx < 0) {
      return buf.substring(0, beginIdx)
    }
    bufIdx += midIdx + 3
    const endIdx = buf.substring(bufIdx).indexOf('\x1b\\')
    if (endIdx < 0) {
      return buf.substring(0, beginIdx)
    }
    bufIdx += endIdx + 2
    buf = buf.substring(0, beginIdx) + buf.substring(bufIdx)
  }
}
