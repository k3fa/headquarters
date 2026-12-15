import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { zipSync } from 'fflate'
import { runUpdate } from '../mac/update.mjs'

// No live network, accounts, Mac tools or production signing keys.
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const releases = 'https://github.com/example/synthetic/releases'
const base = 'https://raw.githubusercontent.com/example/synthetic/downloads/'
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const current = '0.5.0'
const newer = '0.10.1'

function release(arch: string, version = newer) {
  const executable = Buffer.alloc(16)
  executable.writeUInt32LE(0xfeedfacf)
  executable.writeUInt32LE(arch === 'arm64' ? 0x100000c : 0x1000007, 4)
  executable.writeUInt32LE(2, 12)
  const archive = Buffer.from(
    zipSync(
      {
        'Headquarters.app/Contents/Info.plist': Buffer.from(version),
        'Headquarters.app/Contents/MacOS/Headquarters': executable,
        'Headquarters.app/Contents/Resources/runtime/node': executable,
      },
      { os: 3, attrs: 0o100755 * 65536, level: 0 },
    ),
  )
  const token = hash(archive)
  const message = Buffer.from(['HQUPDATE1', version, arch, token].join(':'))
  const comment = Buffer.from(message.toString() + ':' + sign(null, message, privateKey).toString('base64'))
  archive.writeUInt16LE(comment.length, archive.length - 2)
  return { bytes: Buffer.concat([archive, comment]), token, executable }
}

type Reply = { version?: string; token?: string; error?: string }
function fixture(t: TestContext, arch = 'arm64') {
  const root = mkdtempSync(join(tmpdir(), 'hq-fetch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const home = join(root, 'home')
  mkdirSync(home)
  const app = join(home, 'Applications/Headquarters.app')
  const folder = join(home, 'HeadquartersUpdate-' + randomUUID())
  const zip = join(folder, 'Update.zip')
  const script = join(app, 'Contents/Resources/updater/update.mjs')
  const executable = join(app, 'Contents/Resources/runtime/node')
  const candidate = release(arch)
  mkdirSync(folder, { mode: 0o700 })
  mkdirSync(dirname(script), { recursive: true })
  writeFileSync(script, '// synthetic updater')
  writeFileSync(join(dirname(script), 'public.pem'), publicKey.export({ type: 'spki', format: 'pem' }))
  for (const file of [executable, join(app, 'Contents/MacOS/Headquarters')]) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, candidate.executable, { mode: 0o755 })
  }
  const plist: Record<string, string> = {
    HQReleasesURL: releases,
    CFBundleIdentifier: 'app.headquarters.daybook',
    CFBundleExecutable: 'Headquarters',
    CFBundleShortVersionString: current,
  }
  const manifest = { version: newer, arm64: hash(candidate.bytes), x86_64: hash(candidate.bytes) }
  const settings = { quarantine: '', block: false }
  const replies: Reply[] = [],
    requests: Array<{ url: string; options: RequestInit }> = []
  const host = {
    home,
    temp: home,
    script,
    executable,
    platform: 'darwin',
    arch,
    run: (cmd: string, args: string[]) => {
      if (cmd === '/usr/bin/plutil') return plist[args[1]]
      if (cmd === '/usr/bin/codesign') return ''
      if (cmd === '/usr/bin/xattr' && args[1] === 'com.apple.quarantine' && args.at(-1) === zip) {
        if (settings.block) throw new Error('private file path: ' + zip)
        if (args[0] === '-w') settings.quarantine = args[2]
        return settings.quarantine + '\n'
      }
      throw new Error('unexpected utility')
    },
    fetch: async (url: string, options: RequestInit) => {
      requests.push({ url, options })
      return responder(url)
    },
    reply: (value: Reply) => replies.push(value),
  }
  let responder = (url: string): Response =>
    url === base + 'latest.json' ? Response.json(manifest) : new Response(new Uint8Array(candidate.bytes))
  async function download(custom?: typeof responder, source = releases, appPath = app) {
    if (custom) responder = custom
    const before = replies.length
    await runUpdate(['download', zip, appPath, current, arch, source], host)
    assert.equal(replies.length, before + 1)
    return replies.at(-1)!
  }
  return { zip, app, settings, manifest, candidate, requests, download, plist, host, replies }
}

for (const arch of ['arm64', 'x86_64']) {
  test(
    'automatic ' +
      arch +
      ' update downloads only its signed ZIP, sets quarantine and remains eligible for revalidation',
    async (t) => {
      const f = fixture(t, arch)
      const reply = await f.download()
      assert.deepEqual(reply, { version: newer, token: f.candidate.token })
      const suffix = arch === 'arm64' ? 'Apple-Silicon' : 'Intel'
      assert.deepEqual(
        f.requests.map((r) => r.url),
        [base + 'latest.json', base + 'v' + newer + '/Headquarters-Mac-' + suffix + '.zip'],
      )
      for (const { options } of f.requests) {
        assert.equal(options.credentials, 'omit')
        assert.equal(options.redirect, 'error')
        assert.equal(options.referrerPolicy, 'no-referrer')
        assert.ok(options.signal instanceof AbortSignal)
        assert.deepEqual(options.headers, { 'Accept-Encoding': 'identity' })
        assert.equal(options.body, undefined)
      }
      assert.match(f.settings.quarantine, /^0083;[a-f0-9]+;Headquarters;[A-F0-9-]{36}$/)
      assert.equal(statSync(f.zip).mode & 0o077, 0)
      assert.deepEqual(readFileSync(f.zip), f.candidate.bytes)
      await runUpdate(['check', f.zip, f.app, current, arch], f.host)
      assert.deepEqual(f.replies.at(-1), reply)
    },
  )
}
test('a current or newer installation does not request a ZIP', async (t) => {
  const f = fixture(t)
  for (const version of [current, '0.4.10']) {
    f.manifest.version = version
    assert.deepEqual(await f.download(), { error: 'current' })
  }
  assert.deepEqual(
    f.requests.map((r) => r.url),
    [base + 'latest.json', base + 'latest.json'],
  )
  assert.equal(existsSync(f.zip), false)
})

test('checking a current app does not require write access to Applications', async (t) => {
  if (process.platform === 'win32' || process.getuid() === 0) return t.skip('Requires POSIX permissions')
  const f = fixture(t)
  const apps = dirname(f.app)
  const original = statSync(apps).mode & 0o777
  f.manifest.version = current
  chmodSync(apps, 0o555)
  try {
    assert.deepEqual(await f.download(), { error: 'current' })
    assert.deepEqual(
      f.requests.map((r) => r.url),
      [base + 'latest.json'],
    )
    assert.equal(existsSync(f.zip), false)
  } finally {
    chmodSync(apps, original)
  }
})

test('a home alias and a resolved temporary folder still refer to the same installed app', async (t) => {
  const f = fixture(t)
  const alias = join(dirname(f.host.home), 'Home alias')
  symlinkSync(f.host.home, alias, 'dir')
  f.host.home = alias
  f.host.temp = alias
  f.host.script = realpathSync(f.host.script)
  f.host.executable = realpathSync(f.host.executable)
  const app = join(alias, 'Applications/Headquarters.app')
  assert.deepEqual(await f.download(undefined, releases, app), { version: newer, token: f.candidate.token })
  assert.deepEqual(readFileSync(f.zip), f.candidate.bytes)
})

test('the running path distinguishes temporary, mounted, ordinary and renamed copies', async (t) => {
  const f = fixture(t)
  const { home } = f.host
  for (const [app, error] of [
    [join(home, 'T/AppTranslocation', randomUUID(), 'd/Headquarters.app'), 'temporaryApp'],
    [join('/Volumes', 'Fixture-' + randomUUID(), 'Headquarters.app'), 'mounted'],
    [join(home, 'Downloads/Headquarters.app'), 'outside'],
    [join(home, 'Applications/Headquarters copy.app'), 'name'],
    [join(home, 'Applications/Headquarters 2A.app'), 'name'],
  ]) {
    assert.deepEqual(await f.download(undefined, releases, app), { error })
  }
  assert.equal(f.requests.length, 0)
  assert.equal(existsSync(f.zip), false)
})

test('an app symlink remains invalid even when the script and runtime match the target', async (t) => {
  const f = fixture(t)
  const target = join(f.host.home, 'Original.app')
  renameSync(f.app, target)
  symlinkSync(target, f.app, 'dir')
  f.host.script = realpathSync(f.host.script)
  f.host.executable = realpathSync(f.host.executable)
  assert.deepEqual(await f.download(), { error: 'installed' })
  assert.equal(f.requests.length, 0)
  assert.equal(existsSync(f.zip), false)
})

test('failed installed app verification reports no private diagnostic or path and never fetches', async (t) => {
  for (const command of ['/usr/bin/plutil', '/usr/bin/codesign']) {
    const f = fixture(t)
    const run = f.host.run
    f.host.run = (cmd, args) => {
      if (cmd === command) throw new Error('Sensitive verification details for ' + f.app)
      return run(cmd, args)
    }
    assert.deepEqual(await f.download(), { error: 'installed' })
    assert.equal(f.requests.length, 0)
  }
})

test('a mismatched installed identity, running script or runtime stops before the network', async (t) => {
  const f = fixture(t)
  f.plist.CFBundleIdentifier = 'invalid.example.other'
  assert.deepEqual(await f.download(), { error: 'installed' })
  f.plist.CFBundleIdentifier = 'app.headquarters.daybook'
  for (const field of ['script', 'executable'] as const) {
    const original = f.host[field]
    f.host[field] = join(f.host.home, 'different-' + field)
    writeFileSync(f.host[field], readFileSync(original), { mode: 0o755 })
    assert.deepEqual(await f.download(), { error: 'installed' })
    f.host[field] = original
  }
  assert.equal(f.requests.length, 0)
})

test('a mismatched or missing private download directory is a temporary storage failure', async (t) => {
  const f = fixture(t)
  const parent = f.host.temp
  f.host.temp = dirname(parent)
  assert.deepEqual(await f.download(), { error: 'temporary' })
  f.host.temp = parent
  rmSync(dirname(f.zip), { recursive: true })
  assert.deepEqual(await f.download(), { error: 'temporary' })
  assert.equal(f.requests.length, 0)
})

test('changing the private folder during a transfer never writes into its replacement', async (t) => {
  const f = fixture(t)
  const folder = dirname(f.zip)
  const reply = await f.download((url) => {
    if (url.endsWith('.json')) return Response.json(f.manifest)
    renameSync(folder, folder + '-old')
    mkdirSync(folder, { mode: 0o700 })
    return new Response(new Uint8Array(f.candidate.bytes))
  })
  assert.deepEqual(reply, { error: 'temporary' })
  assert.equal(existsSync(f.zip), false)
})

test('a private folder write error is distinct from an invalid download', async (t) => {
  if (process.platform === 'win32' || process.getuid() === 0) return t.skip('Requires POSIX permissions')
  const f = fixture(t)
  chmodSync(dirname(f.zip), 0o500)
  try {
    assert.deepEqual(await f.download(), { error: 'temporary' })
    assert.equal(f.requests.length, 2)
    assert.equal(existsSync(f.zip), false)
  } finally {
    chmodSync(dirname(f.zip), 0o700)
  }
})

test('only the release repository pinned by the installed bundle is eligible', async (t) => {
  const f = fixture(t)
  assert.deepEqual(await f.download(undefined, 'https://github.com/example/other/releases'), {
    error: 'unavailable',
  })
  for (const source of [
    'https://github.com/../repo/releases',
    'https://github.com@other.invalid/a/b/releases',
    'https://github.com/a/b/releases?redirect',
    'http://github.com/a/b/releases',
  ]) {
    f.plist.HQReleasesURL = source
    assert.deepEqual(await f.download(undefined, source), { error: 'unavailable' })
  }
  assert.equal(f.requests.length, 0)
})
test('malformed, oversized and URL-bearing manifests fail before downloading any app', async (t) => {
  const f = fixture(t)
  for (const manifest of [
    null,
    { ...f.manifest, version: '../2.0.0' },
    { ...f.manifest, arm64: 'not a checksum' },
    { ...f.manifest, zip: 'https://example.invalid/update' },
    'x'.repeat(4097),
  ]) {
    assert.deepEqual(await f.download(() => Response.json(manifest)), { error: 'invalid' })
  }
  assert.ok(f.requests.every((r) => r.url === base + 'latest.json'))
  assert.equal(existsSync(f.zip), false)
})
test('network and redirect errors expose no private details, and oversize responses never reach disk', async (t) => {
  const f = fixture(t)
  for (const error of [
    () => {
      throw Error('private transport error')
    },
    () => new Response(null, { status: 302, headers: { Location: 'https://other.invalid' } }),
    () => new Response(null, { status: 503 }),
  ]) {
    assert.deepEqual(await f.download(error), { error: 'network' })
  }
  assert.deepEqual(
    await f.download((url) =>
      url.endsWith('.json')
        ? Response.json(f.manifest)
        : new Response('a', { headers: { 'Content-Length': '200000001' } }),
    ),
    { error: 'invalid' },
  )
  assert.equal(existsSync(f.zip), false)
})
test('unsigned, corrupted, mislabeled and mismatched releases fail closed even if the manifest is modified', async (t) => {
  const f = fixture(t)
  const bad = Buffer.from(f.candidate.bytes)
  bad[1] ^= 1
  for (const [payload, error] of [
    [bad, 'invalid'],
    [release('x86_64').bytes, 'architecture'],
    [release('arm64', '0.10.2').bytes, 'invalid'],
    [Buffer.from('unsigned'), 'invalid'],
  ] as const) {
    f.manifest.arm64 = hash(payload)
    const result = await f.download((url) =>
      url.endsWith('.json') ? Response.json(f.manifest) : new Response(new Uint8Array(payload)),
    )
    assert.deepEqual(result, { error })
    assert.equal(existsSync(f.zip), false)
  }
  f.manifest.arm64 = 'a'.repeat(64)
  assert.deepEqual(
    await f.download((url) =>
      url.endsWith('.json') ? Response.json(f.manifest) : new Response(new Uint8Array(f.candidate.bytes)),
    ),
    { error: 'invalid' },
  )
  assert.equal(existsSync(f.zip), false)
})
test('failed quarantine removes only the new file and existing paths are never overwritten', async (t) => {
  const f = fixture(t)
  f.settings.block = true
  assert.deepEqual(await f.download(), { error: 'unavailable' })
  assert.equal(existsSync(f.zip), false)
  f.settings.block = false
  const old = join(dirname(f.zip), 'existing')
  writeFileSync(old, 'keep me')
  symlinkSync(old, f.zip)
  assert.deepEqual(await f.download(), { error: 'temporary' })
  assert.equal(readFileSync(old, 'utf8'), 'keep me')
})
