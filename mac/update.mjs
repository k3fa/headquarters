// Runs only in a separate bundled Node process. The renderer never supplies
// paths or keys. The chosen file is authenticated before any extraction.
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const maxBytes = 200_000_000
const bundleID = 'app.headquarters.daybook'
const appName = 'Headquarters.app'
const script = fileURLToPath(import.meta.url)
class Failure extends Error {}
function requireValid(value, reason = 'invalid') {
  if (!value) throw new Failure(reason)
}

function versionParts(value) {
  requireValid(/^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value))
  return value.split('.').map(Number)
}

// Our release builder writes a single-disk, non-ZIP64 archive with regular
// files only. Reject unexpected layouts, links and ambiguous paths before ditto.
function validateLayout(bytes, end) {
  const count = bytes.readUInt16LE(end + 10)
  const start = bytes.readUInt32LE(end + 16)
  requireValid(!bytes.readUInt32LE(end + 4) && count === bytes.readUInt16LE(end + 8))
  requireValid(count > 0 && count < 4096 && start + bytes.readUInt32LE(end + 12) === end)
  const names = new Set()
  let at = start,
    offset = 0,
    unpacked = 0
  for (let i = 0; i < count; i++) {
    requireValid(at + 46 <= end && bytes.readUInt32LE(at) === 0x02014b50)
    const n = bytes.readUInt16LE(at + 28)
    const name = bytes.subarray(at + 46, at + 46 + n).toString('latin1')
    requireValid(name.startsWith(appName + '/Contents/') && /^[A-Za-z0-9_./ -]+$/.test(name))
    requireValid(!name.split('/').some((part) => !part || part === '.' || part === '..'))
    const lower = name.toLowerCase()
    requireValid(!names.has(lower))
    names.add(lower)
    requireValid(bytes.readUInt32LE(at + 38) >>> 28 === 8)
    requireValid(!bytes.readUInt16LE(at + 8) && [0, 8].includes(bytes.readUInt16LE(at + 10)))
    requireValid(bytes.readUInt32LE(at + 42) === offset && offset + 30 + n <= start)
    requireValid(bytes.readUInt32LE(offset) === 0x04034b50)
    requireValid(bytes.subarray(offset + 6, offset + 28).equals(bytes.subarray(at + 8, at + 30)))
    requireValid(bytes.subarray(offset + 30, offset + 30 + n).toString('latin1') === name)
    // No extra fields, file comments, or data descriptors.
    requireValid(!bytes.readUInt16LE(offset + 28) && !bytes.readUInt32LE(at + 30))
    unpacked += bytes.readUInt32LE(at + 24)
    requireValid(unpacked <= 500_000_000)
    offset += 30 + n + bytes.readUInt32LE(at + 20)
    at += 46 + n
  }
  requireValid(at === end && offset === start && names.has('headquarters.app/contents/info.plist'))
}

export function verifyArchive(bytes, pem, current, arch) {
  requireValid(bytes.length <= maxBytes)
  const comment = bytes.lastIndexOf('HQUPDATE1:')
  const end = comment - 22
  requireValid(end > 0 && bytes.length - comment <= 256)
  requireValid(
    bytes.readUInt32LE(end) === 0x06054b50 && bytes.readUInt16LE(comment - 2) === bytes.length - comment,
  )
  const fields = bytes.subarray(comment).toString('latin1').split(':')
  const [, version, cpu, token, signature] = fields
  requireValid(fields.length === 5 && ['x86_64', 'arm64'].includes(cpu) && /^[a-f0-9]{64}$/.test(token))
  const candidate = versionParts(version)
  const installed = versionParts(current)
  const sig = Buffer.from(signature, 'base64')
  requireValid(sig.length === 64 && sig.toString('base64') === signature)
  const key = createPublicKey(pem)
  requireValid(key.asymmetricKeyType === 'ed25519')
  requireValid(verify(null, bytes.subarray(comment, bytes.length - signature.length - 1), key, sig))
  // Reconstruct the unsigned ZIP's original zero comment length for hashing.
  const hash = createHash('sha256')
    .update(bytes.subarray(0, comment - 2))
    .update(Buffer.alloc(2))
    .digest('hex')
  requireValid(hash === token)
  validateLayout(bytes, end)
  requireValid(cpu === arch, 'architecture')
  const delta = candidate.map((n, i) => n - installed[i]).find((v) => v !== 0)
  requireValid(delta !== undefined, 'current')
  requireValid(delta > 0, 'older')
  return { version, token }
}

// The manifest is only a hint. It cannot supply an executable URL or an
// authentication key. Accept bytes only from the repository pinned by the app.
async function receive(host, url, limit, timeout) {
  try {
    const response = await host.fetch(url, {
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: { 'Accept-Encoding': 'identity' },
      signal: AbortSignal.timeout(timeout),
    })
    try {
      requireValid(response.status === 200 && !response.redirected && response.body, 'network')
      requireValid(!response.url || response.url === url, 'network')
      const header = response.headers.get('content-length')
      const size = header === null ? 0 : Number(header)
      requireValid(header === null || (Number.isSafeInteger(size) && size > 0 && size <= limit))
      // Bound actual streamed bytes even if Content-Length is absent or wrong.
      // A contiguous buffer also bounds overhead for very small chunks.
      let buffer = Buffer.allocUnsafe(size || Math.min(limit, 65536))
      let used = 0
      for await (const chunk of response.body) {
        const end = used + chunk.byteLength
        requireValid(end <= limit)
        if (end > buffer.length) {
          const next = Buffer.allocUnsafe(Math.min(limit, Math.max(end, buffer.length * 2)))
          buffer.copy(next, 0, 0, used)
          buffer = next
        }
        buffer.set(chunk, used)
        used = end
      }
      requireValid(used && (!size || response.headers.has('content-encoding') || used === size))
      return buffer.subarray(0, used)
    } finally {
      if (response.body && !response.body.locked) await response.body.cancel().catch(() => {})
    }
  } catch (error) {
    if (error instanceof Failure) throw error
    throw new Failure('network')
  }
}

function privateDownload(host, zip) {
  const dir = dirname(zip)
  requireValid(isAbsolute(zip) && zip === join(dir, 'Update.zip'), 'temporary')
  requireValid(
    /^HeadquartersUpdate-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(basename(dir)),
    'temporary',
  )
  const folder = lstatSync(dir)
  requireValid(
    folder.isDirectory() && folder.uid === process.getuid() && (folder.mode & 0o077) === 0,
    'temporary',
  )
  requireValid(dirname(realpathSync(dir)) === realpathSync(host.temp), 'temporary')
  requireValid(!lstatSync(zip, { throwIfNoEntry: false }), 'temporary')
  return folder
}

async function download(host, zip, app, current, arch, releases, key) {
  const repo = /^https:\/\/github\.com\/([a-z0-9-]{1,39})\/([a-z0-9_.-]{1,100})\/releases$/i.exec(releases)
  requireValid(repo && !['.', '..'].includes(repo[2]), 'unavailable')
  const pinned = host.run('/usr/bin/plutil', [
    '-extract',
    'HQReleasesURL',
    'raw',
    '-o',
    '-',
    join(app, 'Contents/Info.plist'),
  ])
  requireValid(pinned.trim() === releases, 'unavailable')
  const base = 'https://raw.githubusercontent.com/' + repo[1] + '/' + repo[2] + '/downloads/'
  let directory
  try {
    directory = privateDownload(host, zip)
  } catch {
    throw new Failure('temporary')
  }
  const info = await receive(host, base + 'latest.json', 4096, 15000)
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(info))
  requireValid(manifest && Object.keys(manifest).length === 3 && typeof manifest.version === 'string')
  for (const cpu of ['arm64', 'x86_64']) {
    requireValid(typeof manifest[cpu] === 'string' && /^[a-f0-9]{64}$/.test(manifest[cpu]))
  }
  const candidate = versionParts(manifest.version)
  const installed = versionParts(current)
  const delta = candidate.map((n, i) => n - installed[i]).find((v) => v !== 0)
  requireValid(delta > 0, 'current')
  const name = arch === 'arm64' ? 'Headquarters-Mac-Apple-Silicon.zip' : 'Headquarters-Mac-Intel.zip'
  const bytes = await receive(host, base + 'v' + manifest.version + '/' + name, maxBytes, 120000)
  requireValid(createHash('sha256').update(bytes).digest('hex') === manifest[arch])
  const result = verifyArchive(bytes, key, current, arch)
  requireValid(result.version === manifest.version)
  // No bytes reach disk until the signature, architecture and version match.
  // The native owner deletes its private folder on cancel, failure or staging.
  let fd,
    file,
    saved = false
  try {
    requireValid(sameEntry(dirname(zip), directory), 'temporary')
    fd = openSync(zip, 'wx', 0o600)
    file = fstatSync(fd)
    writeFileSync(fd, bytes)
    saved = true
    const quarantine =
      '0083;' + Math.floor(Date.now() / 1000).toString(16) + ';Headquarters;' + randomUUID().toUpperCase()
    host.run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', quarantine, zip])
    const value = host.run('/usr/bin/xattr', ['-p', 'com.apple.quarantine', zip])
    requireValid(value.trim() === quarantine, 'unavailable')
    return result
  } catch {
    if (file) {
      const now = lstatSync(zip, { throwIfNoEntry: false })
      if (now?.dev === file.dev && now.ino === file.ino) unlinkSync(zip)
    }
    throw new Failure(saved ? 'unavailable' : 'temporary')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function readCandidate(zip) {
  requireValid(isAbsolute(zip) && /\.zip$/i.test(zip))
  const fd = openSync(zip, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    requireValid(stat.isFile() && stat.size > 0 && stat.size <= maxBytes)
    const bytes = Buffer.allocUnsafe(stat.size)
    let pos = 0
    while (pos < stat.size) {
      const n = readSync(fd, bytes, pos, stat.size - pos, pos)
      requireValid(n > 0)
      pos += n
    }
    requireValid(fstatSync(fd).size === pos)
    return { bytes, stat }
  } finally {
    closeSync(fd)
  }
}

function sameEntry(path, old) {
  const current = lstatSync(path, { throwIfNoEntry: false })
  return current && old.dev === current.dev && old.ino === current.ino && old.ctimeMs === current.ctimeMs
}

// The temporary copy contains exactly the verified bytes. Carry the download's
// quarantine through extraction and keep Launch Services in charge of opening.
function stage(host, scratch, zip, bytes, stat, version, arch) {
  const { run } = host
  const copy = join(scratch, 'Update.zip')
  const candidate = join(scratch, appName)
  const quarantine = 'com.apple.quarantine'
  const attributes = run('/usr/bin/xattr', [zip]).split('\n')
  let hex
  if (attributes.includes(quarantine)) {
    hex = run('/usr/bin/xattr', ['-px', quarantine, zip]).replace(/\s/g, '')
    requireValid(/^(?:[\da-f]{2}){1,4096}$/i.test(hex))
  }
  requireValid(sameEntry(zip, stat))
  writeFileSync(copy, bytes, { mode: 0o600, flag: 'wx' })
  if (hex) run('/usr/bin/xattr', ['-wx', quarantine, hex, copy])
  run('/usr/bin/ditto', ['-x', '-k', '--qtn', copy, scratch])
  unlinkSync(copy)
  requireValid(readdirSync(scratch).length === 1 && lstatSync(candidate).isDirectory())
  if (hex) run('/usr/bin/xattr', ['-wx', quarantine, hex, candidate])
  verifyBundle(run, candidate, version, arch)
  return candidate
}

function verifyBundle(run, app, version, arch) {
  const plist = join(app, 'Contents/Info.plist')
  for (const [key, value] of Object.entries({
    CFBundleIdentifier: bundleID,
    CFBundleExecutable: 'Headquarters',
    CFBundleShortVersionString: version,
  })) {
    requireValid(run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist]).trim() === value)
  }
  for (const name of ['MacOS/Headquarters', 'Resources/runtime/node']) {
    const path = join(app, 'Contents', name)
    requireValid(lstatSync(path).isFile())
    accessSync(path, constants.X_OK)
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const header = Buffer.alloc(16)
      requireValid(readSync(fd, header, 0, header.length, 0) === 16)
      requireValid(header.readUInt32LE(0) === 0xfeedfacf && header.readUInt32LE(12) === 2)
      requireValid(header.readUInt32LE(4) === (arch === 'arm64' ? 0x100000c : 0x1000007), 'architecture')
    } finally {
      closeSync(fd)
    }
  }
  run('/usr/bin/codesign', ['--verify', '--strict', app])
  run('/usr/bin/codesign', ['--verify', '--strict', join(app, 'Contents/Resources/runtime/node')])
}

// Resolve the running bundle, never search for another installed copy. A Mac
// may present the same Applications directory through different volume paths.
// Keep all staging, replacement and recovery on the running copy's volume.
function installationPath(home, supplied) {
  requireValid(isAbsolute(supplied) && !supplied.split('/').includes('..'), 'outside')
  const target = join(supplied, '.')
  if (target.includes('/AppTranslocation/')) throw new Failure('temporaryApp')
  const root = dirname(target)
  const system = '/Applications'
  const personal = join(home, 'Applications')
  const data = '/System/Volumes/Data/Applications'
  const mounted = /^\/Volumes\/[^/]+\/Applications$/.test(root)
  const where = target.startsWith('/Volumes/') ? 'mounted' : 'outside'
  const ordinary = root === personal || root === system || root === data || mounted
  // A home-directory alias can be expanded by the launcher or by Node.
  requireValid(ordinary || root === join(realpathSync(home), 'Applications'), where)
  requireValid(/^Headquarters(?: [1-9]\d*| \([1-9]\d*\))?\.app$/.test(basename(target)), 'name')
  requireValid(lstatSync(target).isDirectory() && lstatSync(root).isDirectory(), 'installed')
  const path = realpathSync(target)
  requireValid(!path.includes('/AppTranslocation/'), 'temporaryApp')
  const parent = dirname(path)
  // Never treat an arbitrary symlinked directory as an Applications folder.
  requireValid(
    parent === system ||
      parent === data ||
      parent === join(realpathSync(home), 'Applications') ||
      (mounted && parent === root),
    where,
  )
  return path
}

function installedApp(host, supplied, current, arch) {
  requireValid(host.platform === 'darwin', 'unavailable')
  requireValid(host.arch === arch && ['x86_64', 'arm64'].includes(arch), 'architecture')
  const app = installationPath(host.home, supplied)
  const resources = join(app, 'Contents/Resources')
  const installed = lstatSync(app)
  requireValid(
    installed.isDirectory() &&
      realpathSync(host.script) === join(resources, 'updater/update.mjs') &&
      realpathSync(host.executable) === join(resources, 'runtime/node'),
    'installed',
  )
  try {
    verifyBundle(host.run, app, current, arch)
  } catch (error) {
    if (error instanceof Failure && error.message === 'architecture') throw error
    throw new Failure('installed')
  }
  requireValid(sameEntry(app, installed), 'installed')
  return { app, installed }
}

function swapAndOpen(host, app, installed, next, backup, version, arch) {
  // Avoid touching another installation if someone replaced the app during
  // the confirmation. Keep the old bundle in a private directory for recovery.
  if (!sameEntry(app, installed)) return
  let moved = false,
    replaced = false
  try {
    verifyBundle(host.run, next, version, arch)
    renameSync(app, backup)
    moved = true
    renameSync(next, app)
    replaced = true
    host.run('/usr/bin/open', ['-n', app])
  } catch {
    if (replaced) renameSync(app, next)
    if (moved && !lstatSync(app, { throwIfNoEntry: false })) renameSync(backup, app)
    const restored = lstatSync(app)
    if (restored.dev === installed.dev && restored.ino === installed.ino) {
      host.run('/usr/bin/open', ['-n', app, '--args', '--hq-update-failed'])
    }
  }
}

// Node can cache process.ppid at startup. A signal of zero probes whether
// that original parent exists without delivering a signal. Only ESRCH confirms
// an exit. A reused PID or inaccessible process prevents the swap.
export function processExists(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  try {
    return process.kill(pid, 0)
  } catch (error) {
    if (error.code === 'ESRCH') return false
    if (error.code === 'EPERM') return true
    throw error
  }
}

export async function runUpdate(args, host) {
  const [mode, zip, supplied, current, arch, token, version, pid] = args
  let scratch,
    ready = false,
    reason = 'installed'
  try {
    requireValid(
      (mode === 'check' && args.length === 5) ||
        (mode === 'install' && args.length === 8) ||
        (mode === 'download' && args.length === 6),
    )
    const parent = Number(pid)
    const alive = () =>
      Number.isSafeInteger(parent) && parent > 1 && parent === host.parent() && host.exists(parent)
    if (mode === 'install') requireValid(alive(), 'busy')
    const { app, installed } = installedApp(host, supplied, current, arch)
    const key = readFileSync(join(app, 'Contents/Resources/updater/public.pem'))
    reason = 'invalid'
    if (mode === 'download') return host.reply(await download(host, zip, app, current, arch, args[5], key))
    const { bytes, stat } = readCandidate(zip)
    const result = verifyArchive(bytes, key, current, arch)
    if (mode === 'check') return host.reply(result)
    requireValid(result.token === token && result.version === version)
    requireValid(alive(), 'busy')
    // No parent write is needed to check a version or verify a ZIP. Attempt
    // the real staging operation only after the user confirms installation.
    try {
      scratch = mkdtempSync(join(dirname(app), '.Headquarters-'))
    } catch (error) {
      throw new Failure(error.code === 'EROFS' ? 'readonly' : 'replace')
    }
    const next = stage(host, scratch, zip, bytes, stat, version, arch)
    requireValid(alive() && sameEntry(app, installed), 'busy')
    host.reply({ ready: true })
    ready = true
    // The AppKit host exits only after the verified successor is staged.
    // Never proceed on timeout or merely because the parent stopped responding.
    for (let n = 0; n < 200 && alive(); n++) await host.wait(100)
    if (alive()) return
    await host.wait(750)
    const backup = join(scratch, 'Previous.app')
    // From this point on the folder may contain the user's previous app.
    // Never delete it, even if replacing or opening the new build fails.
    scratch = undefined
    swapAndOpen(host, app, installed, next, backup, version, arch)
  } catch (error) {
    if (!ready) host.reply({ error: error instanceof Failure ? error.message : reason })
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  }
}

// Node resolves its module URL even when Launch Services used a home alias.
function isEntrypoint() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === script
  } catch {
    return false
  }
}

if (isEntrypoint()) {
  const home = homedir()
  const originalParent = process.ppid
  runUpdate(process.argv.slice(2), {
    home,
    temp: tmpdir(),
    fetch,
    script,
    executable: process.execPath,
    platform: process.platform,
    arch: process.arch === 'x64' ? 'x86_64' : process.arch,
    parent: () => originalParent,
    exists: processExists,
    wait,
    run: (program, args) =>
      execFileSync(program, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        encoding: 'utf8',
        timeout: 20_000,
        env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      }),
    reply: (result) => writeSync(1, JSON.stringify(result) + '\n'),
  }).catch(() => {
    process.exitCode = 1
  })
}
