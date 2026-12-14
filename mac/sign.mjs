// Release tooling only. The matching private key lives outside all checkouts.
// Preserve a normal Finder-compatible ZIP with a signed archive comment.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const [zip, version, arch] = process.argv.slice(2)
if (
  !zip ||
  !/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(version) ||
  !['arm64', 'x86_64'].includes(arch)
)
  throw new Error('Invalid Mac signing parameters')
const keyPath = realpathSync(process.env.HQ_UPDATE_KEY)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
if (keyPath.startsWith(root + sep) || statSync(keyPath).mode & 0o077)
  throw new Error('The update key must be private and outside the checkout')
const key = createPrivateKey(readFileSync(keyPath))
const pub = createPublicKey(readFileSync(new URL('./public.pem', import.meta.url)))
if (key.asymmetricKeyType !== 'ed25519' || !createPublicKey(key).equals(pub))
  throw new Error('Update signer does not match the packaged public key')
const bytes = readFileSync(zip)
if (
  bytes.length < 22 ||
  bytes.length > 199999700 ||
  bytes.readUInt32LE(bytes.length - 22) !== 0x06054b50 ||
  bytes.readUInt16LE(bytes.length - 2) !== 0
)
  throw new Error('Expected an unsigned Mac release ZIP')
const hash = createHash('sha256').update(bytes).digest('hex')
const message = Buffer.from(['HQUPDATE1', version, arch, hash].join(':'), 'ascii')
const signature = sign(null, message, key)
if (!verify(null, message, pub, signature)) throw new Error('Invalid update signature')
const comment = Buffer.from(message.toString('ascii') + ':' + signature.toString('base64'), 'ascii')
bytes.writeUInt16LE(comment.length, bytes.length - 2)
writeFileSync(zip, Buffer.concat([bytes, comment]))
