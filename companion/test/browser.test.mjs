// Node 22.18+ can import erasable TypeScript without any installed packages.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { fixture, messages } from './fixture.mjs'

async function browser(t, url, responder) {
  const location = new URL(url)
  const store = new Map()
  let destination
  location.assign = (value) => {
    destination = new URL(value)
  }
  const sessionStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  }
  const history = {
    state: null,
    replaceState: (state, unused, next) => {
      location.href = new URL(next, location.origin)
    },
  }
  const original = globalThis.fetch
  const requests = []
  globalThis.window = { location, sessionStorage, history, isSecureContext: true }
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init })
    return responder(url, init, original)
  }
  t.after(() => {
    delete globalThis.window
    globalThis.fetch = original
  })
  const providers = await import('../../src/providers/index.ts?case=' + encodeURIComponent(t.name))
  return {
    ...providers,
    store,
    location,
    requests,
    get target() {
      return destination
    },
    complete(params) {
      location.search = new URLSearchParams(params).toString()
    },
  }
}

test('OpenRouter S256, state, callback cleanup, memory-only key, scoped messages and disconnect', async (t) => {
  const app = await browser(t, 'https://site.invalid/app/?p=private#connections', (url, init) => {
    if (url.endsWith('/auth/keys')) return Response.json({ key: 'ephemeral-test-key' })
    return Response.json({ choices: [{ message: { content: 'Hello there' } }] })
  })
  assert.equal((await app.getProviderStatus()).chatgpt, 'offline')
  await assert.rejects(app.connectProvider('chatgpt'), { code: 'offline' })
  assert.equal(app.requests.length, 0)
  await app.connectProvider('openrouter')
  const auth = app.target
  assert.equal(auth.origin, 'https://openrouter.ai')
  assert.equal(auth.pathname, '/auth')
  assert.equal(auth.searchParams.get('callback_url'), 'https://site.invalid/app/')
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  assert.doesNotMatch(auth.href, /private|connections/)
  const saved = JSON.parse([...app.store.values()][0])
  assert.equal(
    createHash('sha256').update(saved.secret).digest('base64url'),
    auth.searchParams.get('code_challenge'),
  )
  assert.equal(auth.searchParams.get('state'), saved.state)
  assert.equal(auth.href.includes(saved.secret), false)
  app.complete({ state: saved.state, code: 'example-code' })
  const done = app.finishProviderLogin()
  assert.equal(app.finishProviderLogin(), done)
  assert.equal(app.location.href, 'https://site.invalid/app/?p=private#connections')
  assert.equal(await done, 'openrouter')
  assert.equal(await app.finishProviderLogin(), null)
  assert.equal((await app.getProviderStatus()).openrouter, 'ready')
  assert.equal(app.store.size, 0)
  assert.equal(app.requests.length, 1)
  assert.equal(app.requests[0].url, 'https://openrouter.ai/api/v1/auth/keys')
  assert.equal(app.requests[0].init.redirect, 'error')
  assert.deepEqual(JSON.parse(app.requests[0].init.body), {
    code: 'example-code',
    code_verifier: saved.secret,
    code_challenge_method: 'S256',
  })
  assert.equal(
    await app.askProvider('openrouter', [
      ...messages.slice(0, -1),
      { ...messages.at(-1), workspace: 'never-sent' },
    ]),
    'Hello there',
  )
  const { url, init } = app.requests.at(-1)
  assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
  assert.equal(init.headers.Authorization, 'Bearer ephemeral-test-key')
  assert.equal(init.credentials, 'omit')
  assert.equal(init.referrerPolicy, 'no-referrer')
  const sent = JSON.parse(init.body)
  assert.equal(sent.model, 'openrouter/free')
  assert.deepEqual(sent.messages, messages)
  assert.equal(sent.provider.data_collection, 'deny')
  assert.equal(
    await app.askProvider('openrouter', messages, undefined, 'vendor/custom-v2:free'),
    'Hello there',
  )
  assert.equal(JSON.parse(app.requests.at(-1).init.body).model, 'vendor/custom-v2:free')
  assert.equal(
    (await (await import('../../src/providers/index.ts?reload')).getProviderStatus()).openrouter,
    'signed-out',
  )
  await app.disconnectProvider('openrouter')
  await assert.rejects(app.askProvider('openrouter', messages), { code: 'signed_out' })
  assert.equal(app.store.size, 0)
})

test('OpenRouter denied, stale, unsolicited or replayed callbacks cannot be exchanged', async (t) => {
  const app = await browser(t, 'https://site.invalid/', () => {
    throw new Error('No fetch expected')
  })
  for (const [state, code] of [
    ['bad', 'test'],
    ['bad', 'test'],
  ]) {
    await app.connectProvider('openrouter')
    app.complete({ code, state })
    await assert.rejects(app.finishProviderLogin(), { code: 'login_failed' })
    assert.equal(app.location.search, '')
  }
  await app.connectProvider('openrouter')
  app.complete({ error: 'access_denied' })
  await assert.rejects(app.finishProviderLogin(), { code: 'login_cancelled' })
  app.complete({ code: 'stale', state: app.target.searchParams.get('state') })
  await assert.rejects(app.finishProviderLogin(), { code: 'login_failed' })
  await app.connectProvider('openrouter')
  const [key, body] = [...app.store.entries()][0]
  app.store.set(key, JSON.stringify({ ...JSON.parse(body), issued: Date.now() - 601_000 }))
  app.complete({ code: 'expired', state: app.target.searchParams.get('state') })
  await assert.rejects(app.finishProviderLogin(), { code: 'login_failed' })
  assert.equal(app.requests.length, 0)
})

test('OpenRouter model validation, billing failures, invalid grants and error redaction', async (t) => {
  let status = 402
  const app = await browser(t, 'https://site.invalid/', (url) =>
    url.endsWith('/auth/keys')
      ? Response.json({ key: 'temporary' })
      : Response.json({ error: { code: status, message: 'sensitive-upstream-text' } }, { status }),
  )
  await app.connectProvider('openrouter')
  app.complete({ code: 'one', state: app.target.searchParams.get('state') })
  await app.finishProviderLogin()
  assert.equal(app.isValidRouterModel('openrouter/free'), true)
  for (const invalid of ['a/b:online', 'invalid', 'https://example.invalid', 'a/b?redirect', 'abc/']) {
    assert.equal(app.isValidRouterModel(invalid), false)
    await assert.rejects(app.askProvider('openrouter', messages, undefined, invalid), {
      code: 'invalid_model',
    })
  }
  assert.equal(app.requests.length, 1)
  for (const [http, code] of [
    [402, 'router_credits'],
    [404, 'router_unavailable'],
    [429, 'rate_limit'],
    [401, 'signed_out'],
  ]) {
    status = http
    await assert.rejects(app.askProvider('openrouter', messages), (error) => {
      assert.equal(error.code, code)
      assert.doesNotMatch(error.message, /sensitive-upstream-text/)
      return true
    })
  }
  assert.equal((await app.getProviderStatus()).openrouter, 'signed-out')
})

test('browser completes loopback OAuth with separate binding and account-aware request', async (t) => {
  const local = await fixture(t)
  const app = await browser(t, local.origin + '/#connections', (path, init, original) =>
    original(local.origin + path, { ...init, headers: { ...init.headers, origin: local.origin } }),
  )
  assert.equal((await app.getProviderStatus()).chatgpt, 'signed-out')
  await app.connectProvider('chatgpt')
  const response = await local.fetch(app.target.pathname + app.target.search)
  const oauth = new URL(response.headers.get('location'))
  local.mock.auth = oauth.searchParams
  const state = local.mock.auth.get('state')
  const callback = await local.callback({ state })
  app.location.href = new URL(callback, local.origin)
  assert.equal(await app.finishProviderLogin(), 'chatgpt')
  assert.equal(app.location.hash, '#connections')
  assert.equal((await app.getProviderStatus()).chatgpt, 'ready')
  assert.equal(app.store.size, 0)
  const catalog = app.getChatgptModels()
  assert.equal(app.getChatgptModels(), catalog)
  assert.equal((await catalog)[0].id, 'visible')
  assert.equal(await app.askProvider('chatgpt', messages), 'All set ✅')
  assert.equal(local.mock.request.model, 'visible')
  await app.disconnectProvider('chatgpt')
  assert.equal((await app.getProviderStatus()).chatgpt, 'signed-out')
  await app.forgetChatgptRegistration()
  assert.equal((await app.getProviderStatus()).chatgptAccounts.length, 0)
  assert.doesNotMatch(JSON.stringify(app.requests), /refresh-a|access-a|id_token_hint/)
})

test('abandoned sign-in cleanup and disconnect interrupt an unfinished router request', async (t) => {
  const started = Promise.withResolvers()
  const app = await browser(t, 'https://site.invalid/', (url, init) => {
    if (url.endsWith('/auth/keys')) return Response.json({ key: 'temporary' })
    return new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason))
      started.resolve()
    })
  })
  await app.connectProvider('openrouter')
  assert.equal(app.store.size, 1)
  assert.equal(await app.finishProviderLogin(), null)
  assert.equal(app.store.size, 0)
  await app.connectProvider('openrouter')
  app.complete({ state: app.target.searchParams.get('state'), code: 'code' })
  await app.finishProviderLogin()
  const sending = app.askProvider('openrouter', messages)
  await started.promise
  await app.disconnectProvider('openrouter')
  await assert.rejects(sending, { name: 'AbortError' })
  assert.equal((await app.getProviderStatus()).openrouter, 'signed-out')
})

test('a spent OpenAI code gets one fresh authorization with the issued client and exact original route', async (t) => {
  const local = await fixture(t)
  local.mock.spentCodes = 1
  const app = await browser(t, local.origin + '/#/connections', (path, init, original) =>
    original(local.origin + path, { ...init, headers: { ...init.headers, origin: local.origin } }),
  )
  await app.connectProvider('chatgpt')
  const callback = async (fields) => {
    const response = await local.fetch(app.target.pathname + app.target.search)
    const oauth = new URL(response.headers.get('location'))
    local.mock.auth = oauth.searchParams
    const state = local.mock.auth.get('state')
    app.location.href = new URL(await local.callback({ state }, fields), local.origin)
    return oauth.searchParams
  }
  const initial = await callback()
  assert.equal(initial.get('client_id'), 'dynamic_agent_client')
  assert.equal(await app.finishProviderLogin(), null)
  assert.equal((await local.read()).accounts.length, 0)
  const retry = await callback({ code: 'test-code' })
  assert.equal(retry.get('client_id'), 'oaiapp_a')
  assert.equal(retry.get('agent_name_hint'), null)
  for (const field of ['state', 'nonce', 'code_challenge'])
    assert.notEqual(retry.get(field), initial.get(field))
  assert.equal(await app.finishProviderLogin(), 'chatgpt')
  assert.equal(app.location.hash, '#/connections')
  assert.equal((await local.read()).accounts.length, 1)
  assert.equal(app.store.size, 0)
})

test('an account change during model selection requires a new explicit account choice before a send', async (t) => {
  const local = await fixture(t)
  const originalAccount = (await local.login()).accountId
  const app = await browser(t, local.origin + '/#/connections', (path, init, original) =>
    original(local.origin + path, { ...init, headers: { ...init.headers, origin: local.origin } }),
  )
  const snapshot = await app.getProviderStatus()
  assert.equal(snapshot.chatgptAccounts[0].id, originalAccount)
  local.mock.user = 'b'
  const other = (await local.login('new')).accountId
  await assert.rejects(app.getChatgptModels(), { code: 'account_changed' })
  // The model picker has seen a switch but the user is still viewing the old account.
  const sent = app.requests.length
  await assert.rejects(app.askProvider('chatgpt', messages, undefined, undefined, originalAccount), {
    code: 'account_changed',
  })
  assert.equal(app.requests.length, sent)
  const fresh = await app.getProviderStatus()
  assert.equal(fresh.chatgptAccounts.find((a) => a.active).id, other)
  await assert.rejects(app.askProvider('chatgpt', messages, undefined, undefined, originalAccount), {
    code: 'account_changed',
  })
  assert.equal(app.requests.filter((r) => r.url.endsWith('/ask')).length, 0)
  assert.equal(local.mock.request, undefined)
  assert.equal(await app.askProvider('chatgpt', messages, undefined, undefined, other), 'All set ✅')
})

test('a 401 always clears the rejected router key, even with a different payload code', async (t) => {
  let calls = 0
  const app = await browser(t, 'https://site.invalid/', (url) => {
    if (url.endsWith('/auth/keys')) return Response.json({ key: 'temporary' })
    calls++
    return Response.json({ error: { code: 'api_key_expired', message: 'example' } }, { status: 401 })
  })
  await app.connectProvider('openrouter')
  app.complete({ state: app.target.searchParams.get('state'), code: 'test' })
  await app.finishProviderLogin()
  await assert.rejects(app.askProvider('openrouter', messages), { code: 'signed_out' })
  assert.equal((await app.getProviderStatus()).openrouter, 'signed-out')
  await assert.rejects(app.askProvider('openrouter', messages), { code: 'signed_out' })
  assert.equal(calls, 1)
})

test('OAuth expires at ten minutes and rejects a future or replayed attempt without exchanging a code', async (t) => {
  const now = Date.UTC(2026, 1, 1, 12)
  t.mock.timers.enable({ apis: ['Date'], now })
  const app = await browser(t, 'https://site.invalid/', () => Response.json({ key: 'ephemeral' }))
  for (const age of [600000, -1]) {
    await app.connectProvider('openrouter')
    const [key, body] = [...app.store.entries()][0]
    app.store.set(key, JSON.stringify({ ...JSON.parse(body), issued: now - age }))
    const callback = { code: 'synthetic', state: app.target.searchParams.get('state') }
    for (let i = 0; i < 2; i++) {
      app.complete(callback)
      await assert.rejects(app.finishProviderLogin(), { code: 'login_failed' })
      assert.equal(app.store.size, 0)
      assert.equal(app.location.search, '')
    }
  }
  assert.equal(app.requests.length, 0)
  await app.connectProvider('openrouter')
  app.complete({ code: 'still-valid', state: app.target.searchParams.get('state') })
  t.mock.timers.tick(599999)
  assert.equal(await app.finishProviderLogin(), 'openrouter')
  assert.equal(app.requests.length, 1)
})

test('a late response from a replaced active account cannot become context for the next turn', async (t) => {
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  let accountId = 'first'
  const data = (fields) => Response.json({ service: 'headquarters-v1', ...fields })
  const app = await browser(t, 'http://127.0.0.1:4317/', (path, init) => {
    if (path.endsWith('/status'))
      return data({
        status: 'ready',
        accounts: [{ id: accountId, label: accountId, active: true, signedIn: true }],
      })
    if (path.endsWith('/ask')) {
      assert.equal(JSON.parse(init.body).accountId, 'first')
      started.resolve()
      return pending.promise
    }
    throw Error('Unexpected request')
  })
  await app.getProviderStatus()
  const first = app.askProvider('chatgpt', messages, undefined, undefined, 'first')
  await started.promise
  accountId = 'second'
  await app.getProviderStatus()
  pending.resolve(data({ text: 'Late first-account response' }))
  await assert.rejects(first, { code: 'account_changed' })
  assert.equal(app.requests.filter((r) => r.url.endsWith('/ask')).length, 1)
})

test('expiry cancels outstanding OpenRouter work, while a temporary failure keeps the same session', async (t) => {
  let mode = 'limited'
  const started = Promise.withResolvers()
  const app = await browser(t, 'https://site.invalid/', (url, init) => {
    if (url.endsWith('/auth/keys')) return Response.json({ key: 'temporary' })
    if (mode === 'limited') return Response.json({ error: { code: 'rate_limit' } }, { status: 429 })
    if (mode === 'revoked') return Response.json({ error: { code: '401' } })
    return new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason))
      started.resolve()
    })
  })
  await app.connectProvider('openrouter')
  app.complete({ state: app.target.searchParams.get('state'), code: 'fake' })
  await app.finishProviderLogin()
  await assert.rejects(app.askProvider('openrouter', messages), { code: 'rate_limit' })
  assert.equal((await app.getProviderStatus()).openrouter, 'ready')
  mode = 'pending'
  const pending = app.askProvider('openrouter', messages)
  await started.promise
  mode = 'revoked'
  await Promise.all([
    assert.rejects(pending, { name: 'AbortError' }),
    assert.rejects(app.askProvider('openrouter', messages), { code: 'signed_out' }),
  ])
  assert.equal((await app.getProviderStatus()).openrouter, 'signed-out')
})
