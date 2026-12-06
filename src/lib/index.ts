/**
 * trzsz2: https://github.com/zxdong262/trzsz2
 * Copyright(c) 2024 Lonny Wong
 * @license MIT
 *
 * Pure protocol implementation without fs/browser dependencies.
 */

// Export version
export { trzszVersion } from './comm.js'

// Export types
export type {
  TrzszFile,
  TrzszFileReader,
  TrzszFileWriter,
  OpenSaveFile,
  ProgressCallback,
  TmuxModeType
} from './comm.js'

// Export interfaces
export type { TrzszOptions } from './options.js'

// Export classes
export { TrzszError } from './comm.js'
export { TrzszBuffer } from './buffer.js'
export { TrzszTransfer } from './transfer.js'
export { TextProgressBar } from './progress.js'

// Export utility functions
export {
  strToUint8,
  strToUtf8,
  uint8ToStr,
  strToArrBuf,
  encodeBuffer,
  decodeBuffer,
  checkDuplicateNames,
  isArrayOfType,
  isVT100End,
  stripServerOutput,
  formatSavedFiles,
  stripTmuxStatusLine,
  TmuxMode
} from './comm.js'

// Export escape functions
export { getEscapeChars, escapeCharsToCodes, escapeData, unescapeData } from './escape.js'

// Export progress functions
export { getEllipsisString } from './progress.js'
