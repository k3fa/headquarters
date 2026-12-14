import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createOpenAI } from '../openai.mjs'
import { fixture, messages } from './fixture.mjs'

test('dynamic registration, protected persistence, minimal model input and scoped sign-out', async (t) => {
  const app = await fixture(t)
  assert.equal((await app.post('status')).status, 'signed-out')
  await assert.rejects(stat(app.directory), { code: 'ENOENT' })
  const { accountId } = await app.login()
  const auth = app.mock.auth
  assert.equal(auth.get('client_id'), 'dynamic_agent_client')
  assert.equal(auth.get('agent_name_hint'), 'Headquarters')
  assert.match(auth.get('ext_agent_host_id'), /^urn:uuid:[a-f0-9-]{36}$/)
  assert.equal(auth.get('redirect_uri'), app.origin + '/auth/callback')
  assert.equal(auth.get('resource'), 'https://api.openai.com/v1')
  assert.equal(
    auth.get('scope'),
    'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
  )
  assert.equal(auth.get('code_challenge_method'), 'S256')
  assert.notEqual(auth.get('nonce'), auth.get('state'))
  assert.ok(accountId)
  const status = await app.post('status')
  assert.equal(status.status, 'ready')
  assert.equal(status.accounts[0].id, accountId)
  assert.equal(status.accounts[0].active, true)
  assert.doesNotMatch(JSON.stringify(status), /access-a|refresh-a|oaiapp_|idToken|subject-a/)
  if (process.getuid) {
    assert.equal((await stat(app.directory)).mode & 0o777, 0o700)
    assert.equal((await stat(join(app.directory, 'session.json'))).mode & 0o777, 0o600)
  }
  await app.start()
  assert.equal((await app.post('status')).status, 'ready')
  assert.deepEqual(
    (await app.post('models', { accountId })).models.map((m) => m.id),
    ['visible', 'another'],
  )
  assert.equal((await app.post('ask', { accountId, messages })).text, 'All set ✅')
  assert.deepEqual(app.mock.request, {
    input: messages.slice(1),
    instructions: messages[0].content,
    model: 'visible',
    store: false,
    stream: true,
  })
  assert.equal((await app.post('ask', { accountId, messages, model: 'private' })).error, 'invalid_model')
  assert.equal((await app.post('ask', { accountId, messages, model: 'another' })).text, 'All set ✅')
  assert.equal(app.mock.request.model, 'another')
  assert.equal((await app.post('disconnect', { accountId })).http, 200)
  assert.equal(app.mock.revocations, 1)
  assert.equal((await app.post('status')).status, 'signed-out')
  assert.equal((await app.read()).accounts[0].tokens, undefined)
  assert.equal((await app.post('ask', { accountId, messages })).error, 'signed_out')
  const reauth = await app.begin()
  assert.equal(app.mock.auth.get('client_id'), 'oaiapp_a')
  assert.equal(app.mock.auth.get('ext_agent_host_id'), auth.get('ext_agent_host_id'))
  assert.equal(app.mock.auth.get('agent_name_hint'), null)
  assert.equal(app.mock.auth.get('id_token_hint'), null)
  await app.callback(reauth, { code: 'test-code' })
  assert.equal((await app.post('finish', reauth)).accountId, accountId)
})

test('rejects invalid, mismatched, replayed and declined callbacks before token exchange', async (t) => {
  const app = await fixture(t)
  const flow = await app.begin()
  assert.equal(await app.callback({ state: 'wrong' }), '/?hq_callback=expired')
  assert.equal((await app.post('finish', flow)).error, 'login_failed')
  await app.callback(flow)
  assert.equal(await app.callback(flow), '/?hq_callback=expired')
  assert.equal((await app.post('finish', { ...flow, binding: flow.state })).error, 'login_failed')
  assert.equal(app.mock.calls.length, 0)
  assert.equal((await app.post('finish', flow)).http, 200)
  assert.equal((await app.post('finish', flow)).error, 'login_failed')
  app.mock.calls = []
  const declined = await app.begin('new')
  await app.callback(declined, { error: 'access_denied', code: 'ignored' })
  assert.equal((await app.post('finish', declined)).error, 'login_cancelled')
  const missing = await app.begin('new')
  await app.callback(missing, { code: 'test-code' })
  assert.equal((await app.post('finish', missing)).error, 'login_failed')
  const changed = await app.begin()
  await app.callback(changed, { code: 'test-code', client_id: 'oaiapp_other' })
  assert.equal((await app.post('finish', changed)).error, 'login_failed')
  assert.equal(app.mock.calls.length, 0)
  assert.equal((await app.post('status')).status, 'ready')
})

test('verifies signature, algorithm, key, identity, issuer, audience, time and nonce before activating', async (t) => {
  const app = await fixture(t)
  for (const claims of [
    { iss: 'https://other.invalid' },
    { aud: 'unknown' },
    { aud: ['oaiapp_a', 'other'] },
    { azp: 'wrong' },
    { nonce: 'wrong' },
    { exp: 1 },
    { iat: 6_000_000_000 },
    { nbf: 6_000_000_000 },
    { sub: '' },
  ]) {
    app.mock.claims = claims
    assert.equal((await app.login()).error, 'login_failed')
  }
  app.mock.claims = {}
  for (const header of [{ alg: 'none' }, { kid: 'other' }, { jku: 'https://other.invalid' }]) {
    app.mock.header = header
    assert.equal((await app.login()).error, 'login_failed')
  }
  app.mock.header = {}
  app.mock.badSignature = true
  assert.equal((await app.login()).error, 'login_failed')
  assert.equal((await app.post('status')).accounts.length, 0)
  assert.equal((await app.read()).accounts.length, 0)
})

test('identity-only consent blocks all inference until explicit permission', async (t) => {
  const app = await fixture(t)
  app.mock.profile = { scope: 'openid email profile offline_access' }
  assert.equal((await app.login()).error, 'plan_disabled')
  const status = await app.post('status')
  const accountId = status.accounts[0].id
  assert.equal(status.status, 'signed-out')
  assert.equal(status.accounts[0].signedIn, true)
  const count = app.mock.calls.length
  assert.equal((await app.post('ask', { accountId, messages })).error, 'plan_disabled')
  assert.equal(app.mock.calls.length, count)
  app.mock.profile = {}
  assert.equal((await app.login(accountId)).http, 200)
  assert.equal(app.mock.auth.get('prompt'), 'consent')
})

test('separate accounts, same email, stale account rejected and active remains on failed switch', async (t) => {
  const app = await fixture(t)
  const first = await app.login()
  app.mock.user = 'b'
  const second = await app.login('new')
  const { accounts } = await app.post('status')
  assert.equal(accounts.length, 2)
  assert.notEqual(accounts[0].label, accounts[1].label)
  assert.equal((await app.post('ask', { accountId: first.accountId, messages })).error, 'account_changed')
  app.mock.user = 'a'
  app.mock.claims = { sub: 'incorrect' }
  assert.equal((await app.login(first.accountId)).error, 'login_failed')
  assert.ok(app.mock.auth.get('id_token_hint'))
  assert.equal((await app.post('status')).accounts.find((a) => a.active).id, second.accountId)
  app.mock.claims = {}
  assert.equal((await app.login(first.accountId)).http, 200)
  assert.equal((await app.post('forget', { accountId: first.accountId })).http, 200)
  const result = await app.post('status')
  assert.equal(result.status, 'signed-out')
  assert.equal(result.accounts.length, 1)
  assert.equal(result.accounts[0].active, false)
  assert.equal(result.accounts[0].signedIn, true)
})

test('access renewal serializes rotation and clears only terminal failures', async (t) => {
  const app = await fixture(t)
  app.mock.expires = 1
  const { accountId } = await app.login()
  app.mock.refreshFailure = 'unavailable'
  app.mock.refreshStatus = 503
  assert.equal((await app.post('ask', { accountId, messages })).error, 'unavailable')
  assert.equal((await app.post('status')).status, 'ready')
  app.mock.refreshFailure = null
  assert.equal((await app.post('ask', { accountId, messages })).text, 'All set ✅')
  const stored = (await app.read()).accounts[0].tokens
  assert.equal(stored.refreshToken, 'refresh-rotated-a')
  assert.equal(stored.accessToken, 'rotated-access-a')
  assert.equal(app.mock.calls.at(-1).options.headers.Authorization, 'Bearer rotated-access-a')
  await app.login()
  app.mock.refreshFailure = 'invalid_grant'
  app.mock.refreshStatus = 400
  assert.equal((await app.post('ask', { accountId, messages })).error, 'signed_out')
  assert.equal((await app.read()).accounts[0].tokens, undefined)
  assert.equal((await app.read()).accounts[0].clientId, 'oaiapp_a')
})

test('untrusted revocation endpoint never receives tokens and local tokens are cleared', async (t) => {
  const app = await fixture(t)
  const { accountId } = await app.login()
  app.mock.revoke = 'https://outside.invalid/'
  assert.equal((await app.post('disconnect', { accountId })).error, 'no_revocation')
  assert.equal(app.mock.revocations, 0)
  assert.equal((await app.read()).accounts[0].tokens, undefined)
})

test('late usage-limit and interrupted streams never return partial text or switch billing', async (t) => {
  const app = await fixture(t)
  const { accountId } = await app.login()
  for (const [terminal, error] of [
    [
      { type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } },
      'usage_limit',
    ],
    [{ type: 'error', code: 'subscription_sharing_usage_unavailable' }, 'unavailable'],
    [{ type: 'response.incomplete' }, 'invalid_response'],
    [{ type: 'ignored' }, 'invalid_response'],
  ]) {
    app.mock.events = [{ type: 'response.output_text.delta', delta: 'partial secret' }, terminal]
    const result = await app.post('ask', { accountId, messages })
    assert.equal(result.error, error)
    assert.doesNotMatch(JSON.stringify(result), /partial secret/)
  }
  app.mock.modelFailure = { error: { code: 'subscription_sharing_user_not_eligible' } }
  app.mock.modelStatus = 403
  assert.equal((await app.post('ask', { accountId, messages })).error, 'ineligible')
  assert.equal((await app.post('status')).status, 'ready')
  assert.equal(app.mock.calls.filter((c) => c.url.endsWith('/responses')).length, 4)
})

test('a second invalid authorization grant cannot cause a redirect loop', async (t) => {
  const app = await fixture(t)
  app.mock.spentCodes = 2
  const { retry } = await app.login()
  assert.ok(retry)
  const response = await app.fetch('/auth/start?state=' + retry.state)
  app.mock.auth = new URL(response.headers.get('location')).searchParams
  await app.callback(retry, { code: 'test-code' })
  assert.equal((await app.post('finish', retry)).error, 'login_failed')
  assert.equal((await app.read()).accounts.length, 0)
})

test('verified identity without offline access survives restart and requires explicit plan permission', async (t) => {
  const app = await fixture(t)
  app.mock.profile = { scope: 'openid email profile', refresh_token: undefined }
  assert.equal((await app.login()).error, 'plan_disabled')
  const initial = await app.read()
  const accountId = initial.accounts[0].id
  assert.equal(initial.accounts[0].tokens.refreshToken, undefined)
  await app.start()
  const status = await app.post('status')
  assert.equal(status.status, 'signed-out')
  assert.equal(status.accounts[0].signedIn, true)
  const calls = app.mock.calls.length
  assert.equal((await app.post('ask', { accountId, messages })).error, 'plan_disabled')
  assert.equal(app.mock.calls.length, calls)
  app.mock.profile = {}
  assert.equal((await app.login(accountId)).accountId, accountId)
  assert.equal(app.mock.auth.get('client_id'), 'oaiapp_a')
  assert.equal(app.mock.auth.get('prompt'), 'consent')
  assert.equal((await app.post('status')).status, 'ready')
})

test('without offline permission no refresh token is retained or used after access expires', async (t) => {
  const app = await fixture(t)
  app.mock.profile = { scope: 'openid resource.invoke chatgpt.tokens.use.direct' }
  app.mock.expires = 20
  const { accountId } = await app.login()
  assert.equal((await app.read()).accounts[0].tokens.refreshToken, undefined)
  assert.equal((await app.post('ask', { accountId, messages })).text, 'All set ✅')
  const now = Date.now()
  t.mock.method(Date, 'now', () => now + 30_000)
  assert.equal((await app.post('status')).status, 'signed-out')
  const calls = app.mock.calls.length
  assert.equal((await app.post('ask', { accountId, messages })).error, 'signed_out')
  assert.equal((await app.post('disconnect', { accountId })).http, 200)
  assert.equal(app.mock.calls.length, calls)
  assert.equal(app.mock.refreshes, 0)
  assert.equal(app.mock.revocations, 0)
})

test('a renewable grant must still include a valid refresh token', async (t) => {
  const app = await fixture(t)
  app.mock.profile = { refresh_token: undefined }
  assert.equal((await app.login()).error, 'login_failed')
  assert.equal((await app.read()).accounts.length, 0)
})

const callsTo = (app, path) => app.mock.calls.filter((call) => call.url.endsWith(path))

// Wrap only the synthetic issuer. No upstream traffic occurs during setup.
async function withIssuerHook(t, hook) {
  const provider = createOpenAI(async (url, options) => {
    const response = await app.mock.fetch(url, options)
    return hook(url, options) ?? response
  })
  const app = await fixture(t, { provider })
  return app
}

test('time spent verifying identity does not extend an access grant', async (t) => {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const app = await withIssuerHook(t, (url) => {
    if (url.endsWith('/jwks.json')) clock += 12_000
  })
  app.mock.profile = { scope: 'openid resource.invoke chatgpt.tokens.use.direct', expires_in: 10 }
  const { accountId } = await app.login()
  assert.equal((await app.post('status')).status, 'signed-out')
  assert.equal((await app.post('ask', { accountId, messages })).error, 'signed_out')
  assert.equal(callsTo(app, '/models').length, 0)
  assert.equal(callsTo(app, '/responses').length, 0)
})

test('a nonrenewable session expiring during model lookup never sends chat text', async (t) => {
  let clock = Date.now()
  t.mock.method(Date, 'now', () => clock)
  const app = await withIssuerHook(t, (url) => {
    if (url.endsWith('/models')) clock += 15_000
  })
  app.mock.profile = { scope: 'openid resource.invoke chatgpt.tokens.use.direct', expires_in: 10 }
  const { accountId } = await app.login()
  const answer = await app.post('ask', { accountId, messages })
  assert.equal(answer.error, 'signed_out')
  assert.equal(callsTo(app, '/responses').length, 0)
  assert.equal(app.mock.refreshes, 0)
})

test('a rejected catalog token can rotate once without replaying a generation', async (t) => {
  const app = await withIssuerHook(t, (url, options) => {
    if (url.endsWith('/models') && options.headers.Authorization === 'Bearer access-a')
      return new Response(null, { status: 401 })
  })
  const { accountId } = await app.login()
  assert.equal((await app.post('ask', { accountId, messages })).text, 'All set ✅')
  assert.equal(app.mock.refreshes, 1)
  assert.equal(callsTo(app, '/models').length, 2)
  assert.equal(callsTo(app, '/responses').length, 1)
  assert.equal(callsTo(app, '/responses')[0].options.headers.Authorization, 'Bearer rotated-access-a')
  await app.start()
  assert.equal((await app.post('ask', { accountId, messages })).text, 'All set ✅')
  assert.equal(app.mock.refreshes, 1)
})

test('persistent catalog rejection stops after one rotation and never sends the prompt', async (t) => {
  const app = await fixture(t)
  const { accountId } = await app.login()
  app.mock.modelStatus = 401
  app.mock.modelFailure = { detail: 'Access denied' }
  assert.equal((await app.post('ask', { accountId, messages })).error, 'signed_out')
  assert.equal(app.mock.refreshes, 1)
  assert.equal(callsTo(app, '/models').length, 2)
  assert.equal(callsTo(app, '/responses').length, 0)
  assert.equal((await app.read()).accounts[0].tokens.refreshToken, 'refresh-rotated-a')
  await app.start()
  app.mock.modelFailure = null
  assert.equal((await app.post('ask', { accountId, messages })).text, 'All set ✅')
  assert.equal(app.mock.refreshes, 2)
  assert.equal(callsTo(app, '/responses').length, 1)
})

test('a late 401 after switching accounts cannot change either session', { timeout: 5000 }, async (t) => {
  const app = await fixture(t)
  const a = await app.login()
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  app.mock.reply = async () => {
    started.resolve()
    await release.promise
    return new Response(null, { status: 401 })
  }
  const pending = app.post('ask', { accountId: a.accountId, messages })
  await started.promise
  app.mock.user = 'b'
  const b = await app.login('new').finally(release.resolve)
  assert.equal((await pending).error, 'account_changed')
  const after = await app.read()
  assert.equal(after.active, b.accountId)
  for (const account of after.accounts) assert.ok(account.tokens.expires > Date.now())
  assert.equal(app.mock.refreshes, 0)
  assert.equal(callsTo(app, '/responses').length, 1)
  assert.equal(callsTo(app, '/responses')[0].options.headers.Authorization, 'Bearer access-a')
})

test('a catalog 401 followed by confirmed revocation signs out only the affected account', async (t) => {
  const app = await fixture(t)
  const a = await app.login()
  app.mock.user = 'b'
  const b = await app.login('new')
  app.mock.modelFailure = { detail: 'Access denied' }
  app.mock.modelStatus = 401
  app.mock.refreshFailure = 'invalid_grant'
  const answer = await app.post('ask', { accountId: b.accountId, messages })
  assert.equal(answer.error, 'signed_out')
  assert.equal(app.mock.refreshes, 1)
  await app.start()
  const status = await app.post('status')
  assert.equal(status.status, 'signed-out')
  assert.equal(status.accounts.find((account) => account.id === a.accountId).signedIn, true)
  assert.equal(status.accounts.find((account) => account.id === b.accountId).signedIn, false)
  assert.equal((await app.read()).accounts[1].clientId, 'oaiapp_b')
  assert.equal(callsTo(app, '/responses').length, 0)
})

test('a 401 after sending never replays the prompt and the next explicit send uses fresh credentials', async (t) => {
  const app = await fixture(t)
  const { accountId } = await app.login()
  app.mock.reply = () => new Response(null, { status: 401 })
  assert.equal((await app.post('ask', { accountId, messages })).error, 'signed_out')
  assert.equal(callsTo(app, '/responses').length, 1)
  app.mock.reply = undefined
  await app.start()
  assert.equal((await app.post('ask', { accountId, messages })).text, 'All set ✅')
  assert.equal(callsTo(app, '/responses').length, 2)
  assert.equal(callsTo(app, '/responses')[1].options.headers.Authorization, 'Bearer rotated-access-a')
  assert.equal(app.mock.refreshes, 1)
})

test('a rejected nonrenewable access token cannot stay ready or be reused after restart', async (t) => {
  const app = await fixture(t)
  app.mock.profile = { scope: 'openid resource.invoke chatgpt.tokens.use.direct' }
  const { accountId } = await app.login()
  app.mock.reply = () =>
    Response.json({ error: { code: 'subscription_sharing_invalid_user' } }, { status: 401 })
  assert.equal((await app.post('ask', { accountId, messages })).error, 'signed_out')
  await app.start()
  assert.equal((await app.post('status')).status, 'signed-out')
  assert.equal((await app.post('ask', { accountId, messages })).error, 'signed_out')
  assert.equal(callsTo(app, '/responses').length, 1)
  assert.equal(app.mock.refreshes, 0)
  assert.equal((await app.read()).accounts[0].clientId, 'oaiapp_a')
})
