import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const windows = process.platform === 'win32'
const extensions = windows ? ['cmd'] : ['sh', 'command']
const marker = 'SYNTHETIC_SERVER'

// Only the preflight and launcher are real. A synthetic server records the
// command and exits without opening a browser, listening or loading accounts.
async function release(t, { manifest = true } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'hq-start-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const name = '試用 HQ ! & (demo)'
  const app = join(base, name)
  const bin = join(base, 'bin')
  const runtime = join('runtime', windows ? 'node.exe' : 'node')
  await mkdir(bin)
  if (!windows) await symlink('/usr/bin/dirname', join(bin, 'dirname'))
  await mkdir(join(app, 'dist', 'assets'), { recursive: true })
  await mkdir(join(app, 'companion'))
  const put = (file, text) => writeFile(join(app, file), text)
  for (const extension of extensions) {
    const file = 'Start Headquarters.' + extension
    await copyFile(join(root, 'launchers', file), join(app, file))
  }
  const files = {
    'dist/index.html':
      '<script type="module" src="/assets/main.js"></script><link rel="stylesheet" href="/assets/main.css">',
    'dist/assets/main.js': '/* synthetic entry */',
    'dist/assets/main.css': '/* synthetic stylesheet */',
    'dist/sw.js': '/* synthetic worker */',
    'companion/server.mjs': `console.log('${marker}', process.argv.slice(2).join(' ')); process.exitCode=Number(process.env.MOCK_EXIT || 0)`,
    'companion/accounts.mjs': 'export {}',
    'companion/openai.mjs': 'export {}',
    'companion/ollama.mjs': 'export {}',
    'package.json': JSON.stringify({ version: '1.2.3' }),
    'companion/check-install.cjs': await readFile(join(root, 'companion/check-install.cjs')),
  }
  for (const [file, text] of Object.entries(files)) await put(file, text)
  if (manifest) {
    const digests = Object.fromEntries(
      Object.entries(files).map(([key, value]) => [key, createHash('sha256').update(value).digest('hex')]),
    )
    await put('release.json', JSON.stringify({ format: 1, version: '1.2.3', files: digests }))
  }
  const versionFixture = join(base, 'version.cjs')
  await writeFile(
    versionFixture,
    "Object.defineProperty(process.versions, 'node', {value:process.env.FIXTURE_VERSION})",
  )
  const nodeAt = (target) =>
    windows ? copyFile(process.execPath, target) : symlink(process.execPath, target)
  async function portable() {
    await nodeAt(join(bin, windows ? 'node.exe' : 'node'))
  }
  async function bundle(working = true) {
    await mkdir(join(app, 'runtime'))
    if (working) await nodeAt(join(app, runtime))
    else await put(runtime, '')
  }
  function run(extension, extra = {}) {
    const file = join(name, 'Start Headquarters.' + extension)
    const env = {
      HOME: base,
      PATH: bin,
      ...(windows && {
        SystemRoot: process.env.SystemRoot,
        ComSpec: process.env.ComSpec,
        PATHEXT: '.EXE;.CMD',
      }),
      ...(extra.FIXTURE_VERSION && { NODE_OPTIONS: '--require="' + versionFixture + '"' }),
      ...extra,
    }
    const command = windows ? process.env.ComSpec : '/bin/sh'
    const args = windows ? ['/d', '/v:off', '/s', '/c', '""' + file + '""'] : [file]
    const result = spawnSync(command, args, {
      cwd: base,
      env,
      timeout: 10000,
      input: windows ? '\r\n' : undefined,
      encoding: 'utf8',
      windowsVerbatimArguments: windows,
    })
    assert.ifError(result.error)
    return { status: result.status, text: result.stdout + result.stderr }
  }
  return { app, base, bin, put, portable, bundle, run }
}

function noLaunch(result, message) {
  assert.notEqual(result.status, 0, result.text)
  assert.doesNotMatch(result.text, new RegExp(marker))
  assert.match(result.text, message)
}

test('portable startup checks for Node and enforces the documented minimum before opening the app', async (t) => {
  const { portable, run } = await release(t)
  const ext = extensions[0]
  noLaunch(run(ext), /needs Node\.js 22\.18/)
  await portable()
  noLaunch(run(ext, { FIXTURE_VERSION: '22.17.9' }), /Found 22\.17\.9/)
  noLaunch(run(ext, { FIXTURE_VERSION: '20.20.0' }), /Found 20\.20\.0/)
  for (const version of ['22.18.0', '24.0.0']) {
    const result = run(ext, { FIXTURE_VERSION: version })
    assert.equal(result.status, 0, result.text)
    assert.match(result.text, /SYNTHETIC_SERVER --open/)
  }
})

test('bundled launchers work from another directory, ignore CDPATH and propagate server failure', async (t) => {
  const { app, base, bundle, run } = await release(t)
  await bundle()
  const shadow = join(base, 'another')
  await mkdir(join(shadow, app.slice(base.length + 1)), { recursive: true })
  for (const ext of extensions) {
    const result = run(ext, { CDPATH: shadow, MOCK_EXIT: '37' })
    assert.equal(result.status, 37, result.text)
    assert.match(result.text, /SYNTHETIC_SERVER --open/)
  }
})

test('an unusable bundled runtime reports the problem and permits a supported portable fallback', async (t) => {
  const { bundle, portable, run } = await release(t)
  await bundle(false)
  const ext = extensions[0]
  noLaunch(run(ext), /bundled Node\.js runtime/)
  await portable()
  const result = run(ext)
  assert.equal(result.status, 0, result.text)
  assert.match(result.text, /SYNTHETIC_SERVER --open/)
})

test('an incomplete extraction and mismatched release never open a broken app', async (t) => {
  const { app, portable, run, put } = await release(t)
  await portable()
  const ext = extensions[0]
  await put('dist/assets/main.js', 'different build')
  noLaunch(run(ext), /Headquarters files do not match/)
  await rm(join(app, 'dist/assets/main.js'))
  noLaunch(run(ext), /Headquarters files are missing/)
  await rm(join(app, 'companion/check-install.cjs'))
  noLaunch(run(ext), /Headquarters files/)
})

test('a built source checkout starts without a release manifest and catches a missing entry bundle', async (t) => {
  const { app, portable, run } = await release(t, { manifest: false })
  await portable()
  const ext = extensions[0]
  const result = run(ext)
  assert.equal(result.status, 0, result.text)
  assert.match(result.text, /SYNTHETIC_SERVER --open/)
  await rm(join(app, 'dist/assets/main.js'))
  noLaunch(run(ext), /Headquarters files/)
})

test('a bundled launch checks the companion and release metadata before opening the server', async (t) => {
  const { put, bundle, portable, run } = await release(t)
  await bundle()
  await portable()
  const ext = extensions[0]
  await put('companion/ollama.mjs', 'export default 123')
  const mismatch = run(ext)
  noLaunch(mismatch, /Headquarters files do not match/)
  assert.equal(mismatch.status, 66)
  await put('companion/ollama.mjs', 'export {}')
  await put('release.json', '{')
  noLaunch(run(ext), /Headquarters files do not match/)
})
