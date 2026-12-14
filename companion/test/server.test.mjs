import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chmod, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { request } from 'node:http'
import { fixture, messages } from './fixture.mjs'

test('serves only expected distribution files from the exact loopback host', async (t) => {
  const app = await fixture(t)
  assert.equal(app.server.address().address, '127.0.0.1')
  const index = await app.fetch('/')
  assert.equal(index.status, 200)
  assert.equal(index.headers.get('x-frame-options'), 'DENY')
  assert.equal(index.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(index.headers.get('cache-control'), 'no-store')
  assert.match(index.headers.get('content-security-policy'), /script-src 'self';/)
  assert.match(index.headers.get('content-security-policy'), /connect-src 'self' https:\/\/openrouter.ai;/)
  assert.equal(index.headers.get('access-control-allow-origin'), null)
  assert.equal(await index.text(), '<!doctype html><title>test</title>')
  await writeFile(join(app.home, 'outside.json'), '{}')
  await writeFile(join(app.dist, '.private.json'), '{}')
  await writeFile(join(app.dist, 'sample.map'), '{}')
  await symlink(join(app.home, 'outside.json'), join(app.dist, 'outside.json'))
  for (const path of [
    '/outside.json',
    '/.private.json',
    '/sample.map',
    '/bogus.js',
    '/auth/start',
    '/%2foutside.json',
  ]) {
    assert.ok((await app.fetch(path)).status >= 400, path)
  }
  const wrongHost = await new Promise((resolve, reject) => {
    const req = request(app.origin, { headers: { host: 'unexpected.invalid' } }, (response) => {
      response.resume()
      resolve(response.statusCode)
    })
    req.on('error', reject).end()
  })
  assert.equal(wrongHost, 403)
})

test('requires JSON, exact Origin and same-origin context for all local API methods', async (t) => {
  const app = await fixture(t)
  const path = '/api/headquarters/connect'
  assert.equal((await app.fetch(path)).status, 403)
  assert.equal((await app.fetch(path, { method: 'OPTIONS' })).status, 403)
  assert.equal((await app.post('connect', {}, { Origin: 'https://unrelated.invalid' })).http, 403)
  assert.equal((await app.post('connect', {}, { Origin: 'null' })).http, 403)
  assert.equal((await app.post('connect', {}, { 'X-Headquarters': '' })).http, 403)
  assert.equal((await app.post('connect', {}, { 'Sec-Fetch-Site': 'cross-site' })).http, 403)
  assert.equal((await app.post('connect', {}, { 'Content-Type': 'text/plain' })).http, 415)
  assert.equal((await app.post('connect', { url: 'https://example.invalid/' })).http, 400)
  assert.equal((await app.post('ask', { messages, tools: [{ type: 'custom' }] })).http, 400)
  assert.equal(
    (await app.post('ask', { messages: [{ role: 'user', content: 'hello', extra: 1 }] })).http,
    400,
  )
  assert.equal(
    (await app.post('ask', { messages: [{ role: 'user', content: 'a'.repeat(401_000) }] })).http,
    413,
  )
  assert.equal((await app.post('unavailable')).http, 404)
  assert.equal(app.mock.calls.length, 0)
})

test('companion declines public credential files and leaves the local app operational', async (t) => {
  if (!process.getuid) return
  const app = await fixture(t)
  await app.login()
  const file = join(app.directory, 'session.json')
  await chmod(file, 0o644)
  await app.start()
  assert.equal((await app.fetch('/')).status, 200)
  assert.equal((await app.post('status')).status, 'unsupported')
  assert.equal((await app.post('connect')).error, 'unsupported')
  await chmod(file, 0o600)
  await app.start()
  assert.equal((await app.post('status')).status, 'ready')
})

test('cancellation aborts generation and concurrent requests cannot race rotating credentials', async (t) => {
  const app = await fixture(t)
  app.mock.expires = 1
  const { accountId } = await app.login()
  const started = Promise.withResolvers()
  const cancelled = Promise.withResolvers()
  app.mock.reply = ({ signal }) =>
    new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        cancelled.resolve()
        reject(signal.reason)
      })
      started.resolve()
    })
  const active = app.post('ask', { accountId, messages })
  await started.promise
  assert.equal((await app.post('ask', { accountId, messages })).error, 'rate_limit')
  assert.equal(app.mock.refreshes, 1)
  assert.equal((await app.post('disconnect', { accountId })).http, 200)
  await cancelled.promise
  assert.equal((await active).error, 'signed_out')
  assert.equal((await app.read()).accounts[0].tokens, undefined)
})
