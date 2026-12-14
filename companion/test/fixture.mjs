// Test-only OpenAI issuer, loopback app and temporary credential directory.
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createCompanion } from '../server.mjs'
import { createOpenAI } from '../openai.mjs'

const fetchLocal = globalThis.fetch
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'test', use: 'sig' }
const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url')
const json = (data, status = 200) => Response.json(data, { status })
const issuer = 'https://auth.openai.com'
const resource = 'https://api.openai.com/v1'
const revoke = issuer + '/api/accounts/oauth/revoke'

function token(header, payload) {
  const body = encode(header) + '.' + encode(payload)
  return body + '.' + sign('RSA-SHA256', Buffer.from(body), pair.privateKey).toString('base64url')
}

function eventStream(events) {
  const text =
    ': stream\r\n\r\n' +
    events.map((event) => 'event: ' + event.type + '\r\ndata: ' + JSON.stringify(event) + '\r\n\r\n').join('')
  const bytes = Buffer.from(text)
  return new Response(
    new ReadableStream({
      start(controller) {
        // Intentionally split UTF-8 scalars, event names, and CRLF delimiters.
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}

export function fakeIssuer() {
  const fake = {
    profile: {},
    header: {},
    expires: 3600,
    claims: {},
    user: 'a',
    events: [
      { type: 'response.output_text.delta', delta: 'All ' },
      { type: 'response.output_text.delta', delta: 'set ✅' },
      { type: 'response.completed', response: { status: 'completed' } },
    ],
    calls: [],
    revoke,
    refreshes: 0,
    revocations: 0,
  }
  fake.fetch = async (url, options) => {
    fake.calls.push({ url, options })
    assert.equal(options.redirect, 'error')
    if (url === issuer + '/.well-known/jwks.json') return json({ keys: [jwk] })
    if (url === issuer + '/.well-known/openid-configuration')
      return json({ issuer, revocation_endpoint: fake.revoke })
    if (url === revoke) {
      fake.revocations++
      assert.equal(options.body.get('token_type_hint'), 'refresh_token')
      assert.ok(options.body.get('token').startsWith('refresh-'))
      return new Response('', { status: fake.revokeStatus ?? 200 })
    }
    if (url === issuer + '/api/accounts/oauth/token') {
      assert.equal(options.method, 'POST')
      const body = Object.fromEntries(options.body)
      const now = Math.floor(Date.now() / 1000)
      assert.equal(body.resource, resource)
      assert.equal(body.client_id, 'oaiapp_' + fake.user)
      assert.equal(body.client_secret, undefined)
      if (body.grant_type === 'refresh_token') {
        fake.refreshes++
        assert.equal(body.scope, undefined)
        assert.ok(body.refresh_token.startsWith('refresh-'))
        if (fake.refreshFailure) return json({ error: fake.refreshFailure }, fake.refreshStatus ?? 400)
        return json({
          access_token: 'rotated-access-' + fake.user,
          refresh_token: 'refresh-rotated-' + fake.user,
          token_type: 'Bearer',
          expires_in: 3600,
        })
      }
      assert.equal(body.grant_type, 'authorization_code')
      assert.equal(body.code, 'test-code')
      assert.equal(body.redirect_uri, fake.auth.get('redirect_uri'))
      assert.equal(
        createHash('sha256').update(body.code_verifier).digest('base64url'),
        fake.auth.get('code_challenge'),
      )
      if (fake.spentCodes > 0) {
        fake.spentCodes--
        return json({ error: 'invalid_grant' }, 400)
      }
      const idToken = token(
        { alg: 'RS256', kid: 'test', ...fake.header },
        {
          iss: issuer,
          aud: body.client_id,
          nonce: fake.auth.get('nonce'),
          iat: now,
          exp: now + 3600,
          sub: 'subject-' + fake.user,
          email: 'test@example.invalid',
          ...fake.claims,
        },
      )
      return json({
        access_token: 'access-' + fake.user,
        refresh_token: 'refresh-' + fake.user,
        token_type: 'Bearer',
        expires_in: fake.expires,
        id_token: fake.badSignature ? idToken + 'A' : idToken,
        scope: fake.auth.get('scope'),
        ...fake.profile,
      })
    }
    if (url === resource + '/models') {
      if (fake.modelFailure) return json(fake.modelFailure, fake.modelStatus)
      return json({
        models: [
          { slug: 'private', display_name: 'Do not display', visibility: 'hidden' },
          { slug: 'visible', display_name: 'Visible', visibility: 'list' },
          { slug: 'another', display_name: 'Other', visibility: 'list' },
        ],
      })
    }
    if (url === resource + '/responses') {
      fake.request = JSON.parse(options.body)
      if (fake.reply) return fake.reply(options)
      return eventStream(fake.events)
    }
    throw new Error('Unexpected fake endpoint')
  }
  return fake
}

export async function fixture(t, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'hq-local-test-'))
  const directory = join(home, 'private')
  const dist = join(home, 'dist')
  await mkdir(dist)
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>test</title>')
  const mock = fakeIssuer()
  const app = {
    home,
    directory,
    dist,
    mock,
    read: async () => JSON.parse(await readFile(join(directory, 'session.json'))),
  }
  app.stop = async () => {
    if (!app.server?.listening) return
    await new Promise((resolve) => {
      app.server.close(resolve)
      app.server.closeAllConnections()
    })
  }
  app.start = async () => {
    await app.stop()
    app.server = await createCompanion({ dist, directory, provider: createOpenAI(mock.fetch), ...options })
    app.server.listen(0, '127.0.0.1')
    await once(app.server, 'listening')
    app.origin = 'http://127.0.0.1:' + app.server.address().port
  }
  app.fetch = (path, init) => fetchLocal(app.origin + path, { redirect: 'manual', ...init })
  app.post = async (route, body = {}, extra = {}) => {
    const r = await app.fetch('/api/headquarters/' + route, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: {
        Origin: app.origin,
        'Content-Type': 'application/json',
        'X-Headquarters': 'headquarters-v1',
        ...extra,
      },
    })
    const result = await r.json()
    assert.equal(result.service, 'headquarters-v1')
    return { ...result, http: r.status }
  }
  app.begin = async (accountId) => {
    const flow = await app.post('connect', { accountId })
    assert.equal(flow.http, 200)
    const start = await app.fetch('/auth/start?state=' + flow.state)
    assert.equal(start.status, 303)
    const target = new URL(start.headers.get('location'))
    assert.equal(target.origin, issuer)
    assert.equal(target.pathname, '/api/accounts/authorize')
    mock.auth = target.searchParams
    return { state: flow.state, binding: flow.binding }
  }
  app.callback = async (flow, fields = { code: 'test-code', client_id: 'oaiapp_' + mock.user }) => {
    const response = await app.fetch(
      '/auth/callback?' + new URLSearchParams({ state: flow.state, ...fields }),
    )
    assert.equal(response.status, 303)
    return response.headers.get('location')
  }
  app.login = async (accountId) => {
    const flow = await app.begin(accountId)
    assert.equal(await app.callback(flow), '/?hq_callback=' + flow.state)
    return app.post('finish', flow)
  }
  t.after(async () => {
    await app.stop()
    await rm(home, { recursive: true, force: true })
  })
  await app.start()
  return app
}

export const messages = [
  { role: 'system', content: 'Keep replies concise.' },
  { role: 'user', content: 'First' },
  { role: 'assistant', content: 'First reply' },
  { role: 'user', content: 'Second' },
]
