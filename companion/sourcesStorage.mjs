// The one-machine source registry is independent of ChatGPT sessions, web
// storage and backups. Never read credentials from other applications.
import { spawn } from 'node:child_process'
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { Fault } from './openai.mjs'

const storageError = () => new Fault('storage', 503)
const sessionLimit = 8 * 1024 * 1024
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

async function privatePath(path, directory) {
  const meta = await lstat(path)
  if (
    !(directory ? meta.isDirectory() : meta.isFile() && meta.nlink === 1) ||
    (process.getuid && (meta.uid !== process.getuid() || (meta.mode & 0o077) !== 0))
  )
    throw storageError()
  return meta
}

async function privateFile(directory, name, limit, optional = false) {
  const file = join(directory, name)
  try {
    await privatePath(directory, true)
    if ((await privatePath(file, false)).size > limit) throw storageError()
    return await readFile(file)
  } catch (error) {
    if (optional && error.code === 'ENOENT') return null
    throw storageError()
  }
}

export async function readSourceConfig(directory) {
  const raw = await privateFile(directory, 'sources.json', 8192, true)
  if (!raw) return {}
  const config = JSON.parse(raw.toString('utf8'))
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw storageError()
  for (const [provider, entry] of Object.entries(config)) {
    if (typeof entry?.clientId !== 'string') throw storageError()
    if (provider === 'google') {
      if (
        !/^[a-zA-Z0-9-]{1,180}\.apps\.googleusercontent\.com$/.test(entry.clientId) ||
        typeof entry.clientSecret !== 'string' ||
        !/^[\x21-\x7e]{1,512}$/.test(entry.clientSecret) ||
        Object.keys(entry).length !== 2
      )
        throw storageError()
    } else if (
      provider !== 'microsoft' ||
      !uuid.test(entry.clientId.toLowerCase()) ||
      Object.keys(entry).length !== 1
    )
      throw storageError()
  }
  return config
}

// security -i reads its command from a private pipe. Only a generated UUID
// and generated hex key can enter the command. The key never appears in argv,
// environment, shell, diagnostic output or the app's file system on a Mac.
function keychain(args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/security', args, {
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 25_000,
    })
    let output = ''
    child.on('error', () => reject(storageError()))
    child.stdin.on('error', () => reject(storageError()))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      output += chunk
    })
    child.once('close', (code) => (code === 0 ? resolve(output.trim()) : reject(storageError())))
    child.stdin.end(input)
  })
}

async function writeNew(path, bytes) {
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.writeFile(bytes)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function encryptionKey(directory, id, create) {
  const fresh = create ? randomBytes(32) : undefined
  if (process.platform === 'darwin') {
    const service = 'app.headquarters.daybook.sources'
    if (fresh) {
      await keychain(
        ['-i'],
        'add-generic-password -s ' + service + ' -a ' + id + ' -w ' + fresh.toString('hex') + '\n',
      )
    }
    // If the login keychain is locked or access denied, fail closed. Never
    // replace a lost key or fall back to a portable key on a Mac.
    const hex = await keychain(['find-generic-password', '-s', service, '-a', id, '-w'])
    if (!/^[0-9a-f]{64}$/.test(hex) || (fresh && hex !== fresh.toString('hex'))) throw storageError()
    return Buffer.from(hex, 'hex')
  }
  // Other platforms use the same owner-only trust boundary as session.json.
  // Treat the whole directory as sensitive, including the separate data key.
  const file = 'sources-' + id + '.key'
  if (fresh) await writeNew(join(directory, file), fresh)
  const bytes = await privateFile(directory, file, 32)
  if (bytes.length !== 32) throw storageError()
  return bytes
}

export function seal(key, purpose, plain) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(purpose))
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
}

export function unseal(key, purpose, value) {
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length < 28 || bytes.toString('base64url') !== value) throw storageError()
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  cipher.setAAD(Buffer.from(purpose))
  cipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
}

export function sourceStore(directory, keyProvider = encryptionKey) {
  const file = 'sources-session.json'
  let key, keyId
  async function load() {
    try {
      const bytes = await privateFile(directory, file, sessionLimit, true)
      if (!bytes) return []
      const data = JSON.parse(bytes.toString('utf8'))
      if (
        data?.version !== 1 ||
        typeof data.keyId !== 'string' ||
        !uuid.test(data.keyId) ||
        typeof data.value !== 'string'
      )
        throw storageError()
      keyId = data.keyId
      key = await keyProvider(directory, keyId, false)
      const rows = JSON.parse(unseal(key, 'hq-sources-v1:' + keyId, data.value))
      if (!Array.isArray(rows)) throw storageError()
      return rows
    } catch {
      throw storageError()
    }
  }

  async function save(rows, signal) {
    const temp = join(directory, '.sources-' + randomUUID())
    try {
      await mkdir(directory, { mode: 0o700, recursive: true })
      await privatePath(directory, true)
      if (!key) {
        keyId = randomUUID()
        key = await keyProvider(directory, keyId, true)
      }
      // Access tokens never leave memory. Only the renewable grant is required
      // to resume the chosen services after relaunch.
      const stored = rows.map(({ access, expires, ...entry }) => entry)
      const value = seal(key, 'hq-sources-v1:' + keyId, JSON.stringify(stored))
      const record = JSON.stringify({ version: 1, keyId, value })
      if (record.length > sessionLimit) throw storageError()
      await writeNew(temp, record)
      signal?.throwIfAborted()
      await rename(temp, join(directory, file))
    } catch {
      await unlink(temp).catch(() => {})
      signal?.throwIfAborted()
      throw storageError()
    }
  }

  return { load, save }
}
