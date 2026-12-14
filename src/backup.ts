import { readBackup, backupData, serializeWorkspace, workspaceLimit } from './validation'
import { parseBackupJson } from './backupJson'
import type { Data } from './types'

// A v1 envelope always uses these fixed parameters. Files cannot supply
// algorithms or increase the amount of work performed by the browser.
const format = 'Headquarters encrypted backup v1'
const encoder = new TextEncoder()
const additionalData = encoder.encode(format)
const iterations = 600_000
const maxBytes = workspaceLimit * 3
export const maxEnvelopeBytes = 16_001_000
export const unlockError = 'Couldn’t unlock the backup. Check the passphrase or choose another file.'
export const unavailable =
  'This browser can’t use encryption here. Open Headquarters over HTTPS or with the local launcher in a current browser.'
export const supportsEncryption = () => Boolean(globalThis.crypto?.subtle)
export function phraseError(phrase: string) {
  const characters = Array.from(phrase)
  if (characters.length > 1024) return 'Use at most 1,024 characters.'
  return characters.filter((c) => /\S/u.test(c)).length < 12 ? 'Use at least 12 non-space characters.' : ''
}
function base64(bytes: Uint8Array) {
  const parts: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 24_576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24_576))))
  }
  return parts.join('')
}
function decode(encoded: unknown, min: number, max = min) {
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(max / 3) * 4) throw Error(unlockError)
  const binary = atob(encoded)
  if (binary.length < min || binary.length > max) throw Error(unlockError)
  const decoded = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) decoded[i] = binary.charCodeAt(i)
  if (base64(decoded) !== encoded) throw Error(unlockError)
  return decoded
}
export type Encrypted = {
  kind: 'encrypted'
  salt: Uint8Array<ArrayBuffer>
  iv: Uint8Array<ArrayBuffer>
  ciphertext: Uint8Array<ArrayBuffer>
}
export function inspectBackup(raw: string): Encrypted | { kind: 'backup'; data: Data } {
  if (raw.length > maxEnvelopeBytes) throw Error('This backup is too large for this workspace.')
  const value = parseBackupJson(raw)
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'format'))
    return { kind: 'backup', data: backupData(value, raw.length) }
  const parsed = value as Record<string, unknown>
  if (parsed.format !== format)
    throw Error('This file isn’t a recognized Headquarters backup. Choose another backup.')
  try {
    if (Object.keys(parsed).length !== 4) throw Error()
    return {
      kind: 'encrypted',
      salt: decode(parsed.salt, 16),
      iv: decode(parsed.iv, 12),
      ciphertext: decode(parsed.ciphertext, 17, maxBytes + 16),
    }
  } catch {
    throw Error(unlockError)
  }
}
async function derive(phrase: string, salt: Uint8Array<ArrayBuffer>, usage: 'encrypt' | 'decrypt') {
  const material = encoder.encode(phrase)
  try {
    const key = await crypto.subtle.importKey('raw', material, 'PBKDF2', false, ['deriveKey'])
    return await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
      key,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage],
    )
  } finally {
    material.fill(0)
  }
}
export async function protectWorkspace(data: Data, phrase: string) {
  if (!supportsEncryption()) throw Error(unavailable)
  const error = phraseError(phrase)
  if (error) throw Error(error)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const raw = serializeWorkspace(data)
  const key = await derive(phrase, salt, 'encrypt')
  const plain = encoder.encode(raw)
  try {
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData, tagLength: 128 },
      key,
      plain,
    )
    return JSON.stringify({
      format,
      salt: base64(salt),
      iv: base64(iv),
      ciphertext: base64(new Uint8Array(encrypted)),
    })
  } finally {
    plain.fill(0)
  }
}
export async function unlockWorkspace(file: Encrypted, phrase: string) {
  if (!supportsEncryption()) throw Error(unavailable)
  if (!phrase || Array.from(phrase).length > 1024) throw Error(unlockError)
  try {
    const key = await derive(phrase, file.salt, 'decrypt')
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: file.iv, additionalData, tagLength: 128 },
      key,
      file.ciphertext,
    )
    const plain = new Uint8Array(decrypted)
    try {
      return readBackup(new TextDecoder('utf-8', { fatal: true }).decode(plain))
    } finally {
      plain.fill(0)
    }
  } catch {
    throw Error(unlockError)
  }
}
