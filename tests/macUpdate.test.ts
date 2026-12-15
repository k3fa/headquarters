import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import test, { type TestContext } from 'node:test'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { unzipSync, zipSync, type Zippable } from 'fflate'
import { runUpdate, verifyArchive, processExists } from '../mac/update.mjs'

// Synthetic signing identity, app, and commands. No real Mac installation or
// publisher credentials are needed to exercise both phases of the helper.
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const pem = publicKey.export({ format: 'pem', type: 'spki' })
const old = '0.4.1',
  next = '0.10.0'
const cpu = 'arm64'
function contents(version: string, arm = true, extra: Zippable = {}) {
  const exe = Buffer.alloc(16)
  exe.writeUInt32LE(0xfeedfacf)
  exe.writeUInt32LE(arm ? 0x100000c : 0x1000007, 4)
  exe.writeUInt32LE(2, 12)
  const plist = Buffer.from(
    JSON.stringify({
      CFBundleIdentifier: 'app.headquarters.daybook',
      CFBundleShortVersionString: version,
      CFBundleExecutable: 'Headquarters',
    }),
  )
  return Buffer.from(
    zipSync(
      {
        'Headquarters.app/Contents/Info.plist': plist,
        'Headquarters.app/Contents/MacOS/Headquarters': exe,
        'Headquarters.app/Contents/Resources/runtime/node': exe,
        ...extra,
      },
      { os: 3, attrs: 0o100755 * 65536, level: 0 },
    ),
  )
}
function signed(version = next, arch = cpu, zip = contents(version)) {
  const hash = createHash('sha256').update(zip).digest('hex')
  const message = Buffer.from(['HQUPDATE1', version, arch, hash].join(':'))
  const comment = Buffer.from(message.toString() + ':' + sign(null, message, privateKey).toString('base64'))
  zip.writeUInt16LE(comment.length, zip.length - 2)
  return Buffer.concat([zip, comment])
}
function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hq temp 更新-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('the release signer and installer agree on EOCD, version, architecture, key and ZIP digest', (t) => {
  const dir = scratch(t),
    root = join(dir, 'source', 'mac')
  const key = join(dir, 'temporary.pem'),
    zip = join(dir, 'test.zip')
  mkdirSync(root, { recursive: true })
  writeFileSync(key, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 })
  writeFileSync(join(root, 'public.pem'), pem)
  copyFileSync(new URL('../mac/sign.mjs', import.meta.url), join(root, 'sign.mjs'))
  const data = contents(next)
  writeFileSync(zip, data)
  execFileSync(process.execPath, [join(root, 'sign.mjs'), zip, next, cpu], { env: { HQ_UPDATE_KEY: key } })
  const bytes = readFileSync(zip)
  assert.deepEqual(verifyArchive(bytes, pem, old, cpu), {
    version: next,
    token: createHash('sha256').update(data).digest('hex'),
  })
  assert.throws(() => verifyArchive(bytes, pem, next, cpu), /^Error: current$/)
  assert.throws(() => verifyArchive(bytes, pem, '1.0.0', cpu), /^Error: older$/)
  assert.throws(() => verifyArchive(bytes, pem, old, 'x86_64'), /^Error: architecture$/)
  const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' })
  assert.throws(() => verifyArchive(bytes, other, old, cpu), /invalid/)
})
test('reject unsigned, modified or malformed files and unsafe even if signed ZIP entries', () => {
  const verify = (input: Buffer) => verifyArchive(input, pem, old, cpu)
  const bytes = signed()
  for (const at of [
    1,
    bytes.indexOf('HQUPDATE1:') - 2,
    bytes.indexOf(next, bytes.indexOf('HQUPDATE1:')),
    bytes.length - 8,
  ]) {
    const bad = Buffer.from(bytes)
    bad[at] ^= 1
    assert.throws(() => verify(bad), /invalid/)
  }
  for (const bad of [
    Buffer.alloc(0),
    contents(next),
    signed('00.10.0'),
    signed('0.5.0-rc1'),
    signed('0.5.0', 'other'),
    bytes.subarray(0, -1),
    Buffer.concat([bytes, Buffer.from('x')]),
  ])
    assert.throws(() => verify(bad), /invalid/)
  for (const path of [
    '../../outside',
    'Headquarters.app/Contents/../outside',
    'Headquarters.app/Contents/info.plist',
  ]) {
    assert.throws(
      () => verify(signed(next, cpu, contents(next, true, { [path]: Buffer.from('fixture') }))),
      /invalid/,
    )
  }
  const link = contents(next, true, {
    'Headquarters.app/Contents/link': [Buffer.from('fixture'), { attrs: 0o120777 * 65536 }],
  })
  assert.throws(() => verify(signed(next, cpu, link)), /invalid/)
})

type Reply = { error?: string; version?: string; token?: string; ready?: boolean }
function fixture(t: TestContext, name = 'Headquarters.app') {
  const home = scratch(t)
  const folder = join(home, 'Applications'),
    app = join(folder, name)
  const zip = join(home, 'HQ (1).zip')
  const script = join(app, 'Contents/Resources/updater/update.mjs')
  const executable = join(app, 'Contents/Resources/runtime/node')
  const replies: Reply[] = [],
    commands: string[][] = []
  const extract = (bytes: Buffer, root: string) => {
    for (const [name, data] of Object.entries(unzipSync(bytes))) {
      const file = join(root, name)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, data, { mode: 0o755 })
    }
  }
  extract(contents(old), folder)
  if (name !== 'Headquarters.app') {
    renameSync(join(folder, 'Headquarters.app'), app)
    // A second copy can coexist in the same folder. Never replace it.
    extract(contents('0.3.0'), folder)
  }
  mkdirSync(dirname(script))
  writeFileSync(script, '// synthetic updater')
  writeFileSync(join(dirname(script), 'public.pem'), pem)
  writeFileSync(zip, signed())
  const version = (root = app) =>
    JSON.parse(readFileSync(join(root, 'Contents/Info.plist'), 'utf8')).CFBundleShortVersionString
  const settings = { hang: false, failOpen: false, blocked: false, killDuringStage: false, pid: 1234 }
  const host = {
    home,
    platform: 'darwin',
    script,
    executable,
    arch: cpu,
    parent: () => 1234,
    exists: (pid: number) => pid === settings.pid,
    wait: async () => {
      if (!settings.hang) settings.pid = 1
    },
    reply: (value: Reply) => {
      if (value.ready) assert.equal(version(), old)
      replies.push(value)
    },
    run: (program: string, args: string[]) => {
      commands.push([program, ...args])
      if (program === '/usr/bin/plutil') return JSON.parse(readFileSync(args.at(-1)!, 'utf8'))[args[1]]
      if (program === '/usr/bin/codesign') {
        if (settings.blocked && args.at(-1)!.includes('/.Headquarters-'))
          throw Error('failed with sensitive details')
      } else if (program === '/usr/bin/xattr') {
        if (args.length === 1) return 'com.apple.quarantine\n'
        if (args[0] === '-px') return '30 30 38 33\n'
      } else if (program === '/usr/bin/ditto') {
        extract(readFileSync(args.at(-2)!), args.at(-1)!)
        if (settings.killDuringStage) settings.pid = 1
      } else if (program === '/usr/bin/open') {
        if (settings.failOpen && !args.includes('--hq-update-failed')) throw Error('launch failed')
      } else throw Error('unexpected utility')
      return ''
    },
  }
  const invoke = async (mode: string, ...args: string[]) => {
    const seen = replies.length
    await runUpdate([mode, zip, app, old, cpu, ...args], host)
    assert.equal(replies.length, seen + 1)
    return replies.at(-1)!
  }
  const check = () => invoke('check')
  const install = (token: string) => invoke('install', token, next, '1234')
  return { app, zip, folder, settings, commands, version, check, install }
}

test('only a fresh signed candidate is staged, readiness precedes quit and the previous app is preserved', async (t) => {
  const f = fixture(t)
  const result = await f.check()
  assert.equal(result.version, next)
  assert.ok(result.token)
  assert.equal(
    f.commands.some(([p]) => p.endsWith('/ditto')),
    false,
  )
  assert.deepEqual(await f.install(result.token), { ready: true })
  assert.equal(f.version(), next)
  const backup = join(
    f.folder,
    readdirSync(f.folder).find((n) => n.startsWith('.Headquarters-'))!,
  )
  assert.equal(statSync(backup).mode & 0o077, 0)
  assert.deepEqual(readdirSync(backup), ['Previous.app'])
  assert.equal(f.version(join(backup, 'Previous.app')), old)
  const attrs = f.commands.filter(([, flag]) => flag === '-wx')
  assert.deepEqual(
    attrs.map((a) => a[3]),
    ['30303833', '30303833'],
  )
  assert.deepEqual(f.commands.at(-1), ['/usr/bin/open', '-n', realpathSync(f.app)])
})

for (const name of ['Headquarters 2.app', 'Headquarters (2).app']) {
  test('updating ' + name + ' replaces and opens only the running copy', async (t) => {
    const f = fixture(t, name)
    const sibling = join(f.folder, 'Headquarters.app')
    const before = statSync(sibling)
    const result = await f.check()
    assert.equal(result.version, next)
    assert.deepEqual(await f.install(result.token!), { ready: true })
    assert.equal(f.version(), next)
    assert.equal(f.version(sibling), '0.3.0')
    assert.equal(statSync(sibling).ino, before.ino)
    assert.deepEqual(f.commands.at(-1), ['/usr/bin/open', '-n', realpathSync(f.app)])
  })
}

test('a write-denied Applications folder permits verification and refuses staging before quit', async (t) => {
  if (process.platform === 'win32' || process.getuid() === 0) return t.skip('Requires POSIX permissions')
  const f = fixture(t)
  const original = statSync(f.folder).mode & 0o777
  chmodSync(f.folder, 0o555)
  try {
    const result = await f.check()
    assert.equal(result.version, next)
    assert.deepEqual(await f.install(result.token!), { error: 'replace' })
    assert.equal(f.version(), old)
    assert.deepEqual(readdirSync(f.folder), ['Headquarters.app'])
    assert.equal(
      f.commands.some(([command]) => ['/usr/bin/ditto', '/usr/bin/open'].includes(command)),
      false,
    )
  } finally {
    chmodSync(f.folder, original)
  }
})

test('swapped files, links and oversized archives fail before extraction without disclosing paths', async (t) => {
  const f = fixture(t)
  const { token } = await f.check()
  writeFileSync(
    f.zip,
    signed(next, cpu, contents(next, true, { 'Headquarters.app/Contents/extra': Buffer.from('different') })),
  )
  assert.deepEqual(await f.install(token!), { error: 'invalid' })
  truncateSync(f.zip, 200_000_001)
  assert.deepEqual(await f.check(), { error: 'invalid' })
  rmSync(f.zip)
  const link = join(f.folder, 'other.zip')
  writeFileSync(link, signed())
  symlinkSync(link, f.zip)
  assert.deepEqual(await f.check(), { error: 'invalid' })
  assert.equal(f.version(), old)
  assert.equal(
    f.commands.some(([p]) => p.endsWith('/ditto')),
    false,
  )
})

test('wrong Mach-O, mismatched Info.plist, failed signature or vanished host leaves installed app intact', async (t) => {
  const f = fixture(t)
  for (const [payload, error] of [
    [contents(next, false), 'architecture'],
    [contents(old), 'invalid'],
  ] as const) {
    writeFileSync(f.zip, signed(next, cpu, payload))
    const { token } = await f.check()
    assert.deepEqual(await f.install(token!), { error })
  }
  writeFileSync(f.zip, signed())
  const { token } = await f.check()
  f.settings.blocked = true
  assert.deepEqual(await f.install(token!), { error: 'invalid' })
  f.settings.blocked = false
  f.settings.killDuringStage = true
  assert.deepEqual(await f.install(token!), { error: 'busy' })
  assert.equal(f.version(), old)
  assert.deepEqual(readdirSync(f.folder), ['Headquarters.app'])
})

test('no replacement when the host remains open past the deadline', async (t) => {
  const f = fixture(t)
  f.settings.hang = true
  assert.deepEqual(await f.install((await f.check()).token!), { ready: true })
  assert.equal(f.version(), old)
  assert.deepEqual(readdirSync(f.folder), ['Headquarters.app'])
  assert.equal(
    f.commands.some(([p]) => p.endsWith('/open')),
    false,
  )
})

test('Launch Services rejection restores the old bundle before opening the previous version', async (t) => {
  const f = fixture(t)
  f.settings.failOpen = true
  assert.deepEqual(await f.install((await f.check()).token!), { ready: true })
  assert.equal(f.version(), old)
  assert.deepEqual(f.commands.at(-1), [
    '/usr/bin/open',
    '-n',
    realpathSync(f.app),
    '--args',
    '--hq-update-failed',
  ])
})

test('the updater notices a real process exit even with an unchanged original PID', async () => {
  const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
    stdio: ['pipe', 'ignore', 'ignore'],
  })
  const closed = once(child, 'exit')
  assert.ok(child.pid)
  assert.equal(processExists(child.pid), true)
  child.stdin.end()
  await closed
  assert.equal(processExists(child.pid), false)
})
