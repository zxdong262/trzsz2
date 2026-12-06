/**
 * trzsz2: https://github.com/zxdong262/trzsz2
 * Copyright(c) 2024 Lonny Wong
 * @license MIT
 *
 * Pure protocol implementation without fs/browser dependencies.
 */

/**
 * Get escape characters for trzsz protocol.
 * @param escapeAll - Whether to escape all special characters.
 * @return Array of escape character pairs.
 */
export function getEscapeChars (escapeAll: boolean): string[][] {
  const escapeChars: string[][] = [
    ['\xee', '\xee\xee'],
    ['\x7e', '\xee\x31']
  ]
  if (escapeAll) {
    const chars = '\x02\x0d\x10\x11\x13\x18\x1b\x1d\x8d\x90\x91\x93\x9d'
    for (let i = 0; i < chars.length; i++) {
      escapeChars.push([chars[i], '\xee' + String.fromCharCode(0x41 + i)])
    }
  }
  return escapeChars
}

/**
 * Convert escape characters to codes.
 * @param escapeChars - Array of escape character pairs.
 * @return Array of escape code triplets.
 */
export function escapeCharsToCodes (escapeChars: string[][]): number[][] {
  const escapeCodes: number[][] = []
  for (let i = 0; i < escapeChars.length; i++) {
    escapeCodes.push([
      escapeChars[i][0].charCodeAt(0),
      escapeChars[i][1].charCodeAt(0),
      escapeChars[i][1].charCodeAt(1)
    ])
  }
  return escapeCodes
}

/**
 * Escape data using escape codes.
 * @param data - The data to escape.
 * @param escapeCodes - Array of escape code triplets.
 * @return The escaped data.
 */
export function escapeData (data: Uint8Array, escapeCodes: number[][]): Uint8Array {
  if (escapeCodes.length === 0) {
    return data
  }

  // Index the negotiated mappings once per chunk. Duplicate mappings use the first match.
  const byByte = new Int32Array(256).fill(-1)
  for (const [byte, prefix, suffix] of escapeCodes) {
    if (byByte[byte] === -1) byByte[byte] = ((prefix & 0xff) << 8) | (suffix & 0xff)
  }
  const buf = new Uint8Array(data.length * 2)
  let idx = 0
  for (let i = 0; i < data.length; i++) {
    const byte = data[i]
    const pair = byByte[byte]
    if (pair < 0) {
      buf[idx++] = byte
    } else {
      buf[idx++] = pair >>> 8
      buf[idx++] = pair & 0xff
    }
  }
  return buf.subarray(0, idx)
}

/**
 * Unescape data using escape codes.
 * @param data - The data to unescape.
 * @param escapeCodes - Array of escape code triplets.
 * @return The unescaped data.
 */
export function unescapeData (data: Uint8Array, escapeCodes: number[][]): Uint8Array {
  if (escapeCodes.length === 0) {
    return data
  }

  const byPrefix: number[][] = []
  for (const [byte, prefix, suffix] of escapeCodes) {
    const suffixes = byPrefix[prefix] ?? (byPrefix[prefix] = [])
    suffixes[suffix] ??= byte
  }
  const buf = new Uint8Array(data.length)
  let idx = 0
  for (let i = 0; i < data.length; i++) {
    const prefix = data[i]
    const byte = byPrefix[prefix]?.[data[i + 1]]
    if (byte === undefined) {
      buf[idx++] = prefix
    } else {
      buf[idx++] = byte
      i++
    }
  }
  return buf.subarray(0, idx)
}
