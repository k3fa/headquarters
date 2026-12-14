// No app registrations or external services. The mock browser, token service,
// profile endpoint and data reader run against disposable loopback fixtures.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { desktopSession } from '../desktop.mjs'
import { Fault } from '../openai.mjs'
import { sourceStore } from '../sourcesStorage.mjs'
import { fixture } from './fixture.mjs'

const registration = {
  google: { clientId: '123-synthetic.apps.googleusercontent.com', clientSecret: 'fixture-secret' },
  microsoft: { clientId: '11111111-1111-4111-9111-111111111111' },
}
const mailScopes = ['mail', 'calendar', 'drive']
const googleApi = 'https://www.googleapis.com/auth/'
const tokens = {
  google: 'https://oauth2.googleapis.com/token',
  microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
}
const endpoints = {
  google: 'https://www.googleapis.com/oauth2/v2/userinfo',
  microsoft: 'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName',
}
const credential = (id, type, count) => 'fixture-' + type + '-' + id + '-' + count
const json = (value, code = 200) => Response.json(value, { status: code })

async function setup(t, { desktop, realFiles = false, realReader = false } = {}) {
  const mock = { opens: [], calls: [], pages: [], refreshes: 0, identity: 'A', ttl: 3600 }
  const key = randomBytes(32)
  const sourceOptions = {
    // No real keychain, including on Darwin.
    keyProvider: realFiles
      ? undefined
      : async () => {
          mock.keyAccesses = (mock.keyAccesses ?? 0) + 1
          if (mock.keyDenied) throw new Error('Keychain inaccessible')
          return key
        },
    openBrowser: async (href) => {
      if (mock.openError) throw new Error('missing browser')
      const url = new URL(href)
      mock.opens.push(url)
      mock.query = url.searchParams
      assert.ok(
        [
          'https://accounts.google.com/o/oauth2/v2/auth',
          'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
        ].includes(url.origin + url.pathname),
      )
      assert.equal(mock.query.get('response_type'), 'code')
      assert.equal(mock.query.get('client_secret'), null)
      assert.equal(mock.query.get('code_challenge_method'), 'S256')
    },
    fetchImpl: async (url, options) => {
      mock.calls.push(url)
      assert.equal(options.redirect, 'error')
      assert.ok(options.signal instanceof AbortSignal)
      if (Object.values(tokens).includes(url)) {
        const provider = url === tokens.google ? 'google' : 'microsoft'
        assert.equal(options.method, 'POST')
        const fields = Object.fromEntries(options.body)
        assert.equal(fields.client_id, registration[provider].clientId)
        assert.equal(fields.client_secret, registration[provider].clientSecret)
        const refreshing = fields.grant_type === 'refresh_token'
        let id = mock.identity
        if (refreshing) {
          mock.refreshes++
          assert.ok(/^fixture-refresh-\w+-\d+$/.test(fields.refresh_token))
          id = fields.refresh_token.split('-')[2]
          if (mock.refreshError) return json({ error: mock.refreshError }, 400)
        } else {
          assert.equal(fields.grant_type, 'authorization_code')
          assert.equal(fields.code, 'valid-code')
          assert.equal(fields.redirect_uri, mock.query.get('redirect_uri'))
          assert.equal(
            createHash('sha256').update(fields.code_verifier).digest('base64url'),
            mock.query.get('code_challenge'),
          )
          if (mock.exchange) await mock.exchange(options.signal)
        }
        return json({
          access_token: credential(id, 'access', mock.refreshes),
          refresh_token: credential(id, 'refresh', mock.refreshes),
          expires_in: mock.ttl,
          token_type: 'Bearer',
          scope: mock.scope ?? (refreshing ? undefined : mock.query.get('scope')),
        })
      }
      if (Object.values(endpoints).includes(url)) {
        assert.match(options.headers.Authorization, /^Bearer fixture-access-/)
        const id = mock.subject ?? options.headers.Authorization.split('-')[2]
        const email = id + '@example.invalid'
        return json(url === endpoints.google ? { id, email, verified_email: true } : { id, mail: email })
      }
      if (realReader && url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/messages?')) {
        assert.match(options.headers.Authorization, /^Bearer fixture-access-A-/)
        return json({ messages: [], resultSizeEstimate: 0 })
      }
      throw Error('Unexpected synthetic endpoint')
    },
    reader: realReader
      ? undefined
      : async (args) => {
          mock.pages.push(args)
          if (mock.read) return mock.read(args)
          return { items: [{ id: 'item' }], next: args.cursor ? '' : 'opaque-continuation' }
        },
  }
  const app = await fixture(t, { desktop, sourceOptions })
  await mkdir(app.directory, { mode: 0o700 })
  const config = join(app.directory, 'sources.json')
  const session = join(app.directory, 'sources-session.json')
  await writeFile(config, JSON.stringify(registration), { mode: 0o600 })
  await app.start()
  const extra = {}
  if (desktop) {
    const result = await app.fetch(desktop.entry)
    extra.cookie = result.headers.get('set-cookie').split(';')[0]
  }
  const post = (name, body) => app.post('sources/' + name, body, extra)
  const start = async (provider = 'google', services = mailScopes, accountId) => {
    const result = await post('start', { provider, services, accountId })
    assert.equal(result.http, 200)
    const state = mock.query.get('state')
    assert.notEqual(result.id, state)
    assert.match(result.id, /^[A-Za-z0-9_-]{43}$/)
    assert.equal(mock.query.get('redirect_uri'), app.origin + '/sources/' + provider + '/callback')
    return { id: result.id, provider, state }
  }
  const callback = async ({ provider, state }, query = 'code=valid-code') => {
    const result = await app.fetch('/sources/' + provider + '/callback?state=' + state + '&' + query)
    assert.equal(result.status, 303)
    assert.equal(result.headers.get('location'), '/sources/return')
    assert.equal(result.headers.get('set-cookie'), null)
  }
  const poll = (flow) => post('poll', { id: flow.id })
  const login = async (...args) => {
    const flow = await start(...args)
    await callback(flow)
    const result = await poll(flow)
    assert.equal(result.http, 200)
    return result.account
  }
  const page = (account, kind = 'mail', cursor = '') => post('page', { accountId: account.id, kind, cursor })
  return {
    app,
    mock,
    config,
    session,
    post,
    start,
    callback,
    poll,
    login,
    page,
    registry: sourceStore(app.directory, sourceOptions.keyProvider),
  }
}

test('without a registration, a normal status request is unchanged and cannot launch a source login', async (t) => {
  const app = await fixture(t, { sourceOptions: { openBrowser: () => assert.fail() } })
  assert.equal((await app.post('status')).sourceProviders, undefined)
  assert.deepEqual((await app.post('sources/status')).providers, [])
  assert.equal((await app.post('sources/start', { provider: 'google', services: ['mail'] })).http, 503)
})

test('source requests require exact origin, schema and available read-only services', async (t) => {
  const { app, mock, post } = await setup(t)
  assert.deepEqual((await app.post('status')).sourceProviders, ['google', 'microsoft'])
  assert.deepEqual((await post('status')).accounts, [])
  assert.equal((await app.post('sources/status', {}, { Origin: 'https://example.invalid' })).http, 403)
  assert.equal((await app.post('sources/start', {}, { 'X-Headquarters': '' })).http, 403)
  for (const services of [[], ['mail', 'mail'], ['send'], ['drive', false], ['mail', {}], 'mail']) {
    assert.equal((await post('start', { provider: 'google', services })).http, 400)
  }
  assert.equal(
    (await post('start', { provider: 'google', services: ['mail'], redirect: 'https://example.invalid' }))
      .http,
    400,
  )
  assert.equal((await post('start', { provider: 'toString', services: ['mail'] })).http, 503)
  assert.deepEqual(mock.opens, [])
  assert.deepEqual(mock.calls, [])
})

test('native window owns OAuth handoff, separate from external browser and from AI accounts', async (t) => {
  const { app, mock, start, post, callback, poll, page } = await setup(t, {
    desktop: desktopSession(),
    realReader: true,
  })
  const flow = await start('google', ['mail'])
  assert.equal(mock.query.get('access_type'), 'offline')
  assert.equal(mock.query.get('scope'), googleApi + 'userinfo.email ' + googleApi + 'gmail.readonly')
  assert.equal((await poll(flow)).pending, true)
  await callback({ ...flow, provider: 'microsoft' })
  await callback({ ...flow, state: flow.id })
  await callback(flow, 'code=a&code=b')
  await callback(flow, 'code=a&state=' + flow.state)
  assert.equal((await poll(flow)).pending, true)
  await callback(flow)
  await callback(flow, 'code=ignored')
  assert.deepEqual(mock.calls, [])
  assert.equal((await app.post('sources/poll', { id: flow.id })).http, 403)
  assert.equal((await app.post('sources/status')).http, 403)
  assert.equal((await poll({ id: flow.state })).error, 'expired')
  const result = await poll(flow)
  assert.equal(result.http, 200)
  assert.equal((await poll(flow)).error, 'expired')
  assert.deepEqual(result.account, {
    id: result.account.id,
    label: 'A@example.invalid',
    services: ['mail'],
    provider: 'google',
    expired: false,
  })
  assert.deepEqual((await post('status')).accounts, [result.account])
  assert.equal((await page(result.account, 'calendar')).http, 403)
  assert.equal((await page(result.account, 'drive')).http, 403)
  assert.deepEqual((await page(result.account)).items, [])
  assert.equal(mock.calls.length, 3)
  const receipt = await app.fetch('/sources/return')
  assert.equal(receipt.status, 200)
  assert.doesNotMatch(await receipt.text(), /code|token|@example/)
})

test('Microsoft uses a public client, Graph identity, delegated scopes and encrypted renewable access', async (t) => {
  const { app, mock, session, post, login, page } = await setup(t)
  mock.scope =
    'https://graph.microsoft.com/User.Read https://graph.microsoft.com/Calendars.Read https://graph.microsoft.com/Files.Read'
  const account = await login('microsoft', ['drive', 'calendar'])
  assert.equal(mock.query.get('scope'), 'offline_access User.Read Files.Read Calendars.Read')
  assert.deepEqual(mock.calls, [tokens.microsoft, endpoints.microsoft])
  const stored = await readFile(session, 'utf8')
  assert.doesNotMatch(stored, /fixture-refresh|@example|clientSecret|microsoft/)
  assert.equal((await page(account)).error, 'denied')
  assert.equal((await page(account, 'drive')).http, 200)
  assert.equal(mock.keyAccesses, 1)
  await app.start()
  assert.deepEqual((await app.post('status')).accounts, [])
  assert.equal(mock.keyAccesses, 1)
  assert.deepEqual((await post('status')).accounts, [account])
  assert.equal((await page(account, 'calendar')).http, 200)
  assert.equal(mock.refreshes, 1)
  assert.equal(mock.pages.at(-1).token, 'fixture-access-A-1')
})

test('superseded, expired, denied and cancelled authorization attempts cannot create connections', async (t) => {
  const { mock, start, post, callback, poll } = await setup(t)
  const old = await start()
  const next = await start('microsoft')
  await callback(old)
  assert.equal((await poll(old)).error, 'expired')
  await callback(next, 'error=access_denied')
  assert.equal((await poll(next)).error, 'denied')
  const cancelled = await start()
  assert.equal((await post('cancel', { id: cancelled.id })).http, 200)
  await callback(cancelled)
  assert.equal((await poll(cancelled)).error, 'expired')
  const expired = await start()
  const future = Date.now() + 600_000
  t.mock.method(Date, 'now', () => future)
  await callback(expired)
  assert.equal((await poll(expired)).error, 'expired')
  assert.deepEqual(mock.calls, [])
  assert.deepEqual((await post('status')).accounts, [])
})

test('cancelling during token exchange discards even a late valid response', async (t) => {
  const { mock, start, callback, poll, post } = await setup(t)
  const flow = await start()
  await callback(flow)
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  mock.exchange = async (signal) => {
    started.resolve(signal)
    await release.promise
  }
  const result = poll(flow)
  const signal = await started.promise
  assert.equal((await post('cancel', { id: flow.id })).http, 200)
  assert.equal(signal.aborted, true)
  release.resolve()
  assert.equal((await result).error, 'cancelled')
  assert.equal(mock.calls.length, 1)
  assert.deepEqual((await post('status')).accounts, [])
})

test('only consented services are accessible and an existing connection cannot silently change identity or scopes', async (t) => {
  const { mock, start, callback, poll, post, login } = await setup(t)
  mock.scope = googleApi + 'userinfo.email ' + googleApi + 'gmail.readonly'
  const partial = await start()
  await callback(partial)
  assert.equal((await poll(partial)).error, 'denied')
  assert.deepEqual((await post('status')).accounts, [])
  mock.scope = undefined
  const account = await login()
  assert.deepEqual(await login(), account)
  const different = await start('google', ['drive'])
  await callback(different)
  assert.equal((await poll(different)).error, 'already_connected')
  mock.identity = 'B'
  const retry = await start('google', mailScopes, account.id)
  await callback(retry)
  assert.equal((await poll(retry)).error, 'wrong_account')
  assert.deepEqual((await post('status')).accounts, [account])
  assert.equal(
    (await post('start', { accountId: account.id, provider: 'microsoft', services: mailScopes })).http,
    400,
  )
})

test('page continuations survive restarts, reject tampering and stay bound to the account and service', async (t) => {
  const { mock, login, page, app } = await setup(t)
  const first = await login()
  mock.identity = 'B'
  const second = await login()
  const { next } = await page(first)
  assert.ok(next && !next.includes('continuation'))
  assert.equal((await page(second, 'mail', next)).error, 'invalid_input')
  assert.equal((await page(first, 'drive', next)).error, 'invalid_input')
  assert.equal((await page(first, 'mail', '!!!' + next)).error, 'invalid_input')
  assert.equal(mock.pages.length, 1)
  assert.equal((await page(second)).http, 200)
  await app.start()
  assert.equal((await page(first, 'mail', next)).next, '')
  assert.equal(mock.pages[2].cursor, 'opaque-continuation')
  assert.equal(mock.pages[2].token, 'fixture-access-A-1')
  assert.equal((await page(second)).http, 200)
  assert.equal(mock.pages[3].token, 'fixture-access-B-2')
})

test('concurrent reads share one credential renewal and a rejected refresh grant expires only that account', async (t) => {
  const { mock, login, page, app, post } = await setup(t)
  const account = await login()
  mock.identity = 'B'
  const other = await login()
  await page(account)
  await page(other)
  await app.start()
  const first = await Promise.all([page(account), page(account, 'calendar'), page(account, 'drive')])
  assert.ok(first.every((r) => r.http === 200))
  assert.equal(mock.refreshes, 1)
  mock.refreshError = 'invalid_grant'
  assert.equal((await page(other)).error, 'expired')
  assert.equal((await page(other)).error, 'expired')
  assert.equal(mock.refreshes, 2)
  assert.deepEqual((await post('status')).accounts, [account, { ...other, expired: true }])
  assert.equal((await page(account)).http, 200)
  mock.refreshError = undefined
  assert.deepEqual(await login('google', mailScopes, other.id), other)
})

test('a read retries a rejected token once, never retries a rate limit and rechecks subject on renewal', async (t) => {
  const { mock, login, page, post } = await setup(t)
  const account = await login()
  mock.read = () => {
    throw new Fault('rate_limited', 429)
  }
  assert.equal((await page(account)).http, 429)
  assert.equal(mock.refreshes, 0)
  mock.read = () => {
    throw new Fault('expired', 401)
  }
  assert.equal((await page(account)).error, 'expired')
  assert.equal(mock.pages.length, 3)
  assert.equal(mock.refreshes, 1)
  assert.equal((await post('status')).accounts[0].expired, true)
  await login('google', mailScopes, account.id)
  mock.subject = 'foreign'
  assert.equal((await page(account)).error, 'expired')
  assert.equal(mock.pages.length, 4)
  assert.equal(mock.refreshes, 2)
})

test('disconnect aborts pending reads, suppresses late results and removes the local grant across restarts', async (t) => {
  const { mock, app, login, page, post } = await setup(t)
  const account = await login()
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  mock.read = async ({ signal }) => {
    started.resolve(signal)
    await release.promise
    return { items: [{ title: 'late' }], next: '' }
  }
  const pending = page(account)
  const signal = await started.promise
  assert.equal((await post('disconnect', { accountId: account.id })).http, 200)
  assert.equal(signal.aborted, true)
  release.resolve()
  const response = await pending
  assert.equal(response.error, 'expired')
  assert.equal(response.items, undefined)
  await app.start()
  assert.deepEqual((await post('status')).accounts, [])
  assert.equal((await page(account)).error, 'expired')
})

test('denied key access and altered registry files fail closed without resetting credentials', async (t) => {
  const { app, mock, login, post, page, session } = await setup(t)
  const account = await login()
  await page(account)
  const original = await readFile(session, 'utf8')
  mock.keyDenied = true
  await app.start()
  assert.equal((await post('status')).error, 'storage')
  assert.equal(await readFile(session, 'utf8'), original)
  mock.keyDenied = false
  assert.deepEqual((await post('status')).accounts, [account])
  const altered = JSON.parse(original)
  altered.value = 'x' + altered.value
  await writeFile(session, JSON.stringify(altered))
  await app.start()
  assert.equal((await post('status')).error, 'storage')
  assert.equal((await app.post('status')).status, 'signed-out')
})

test(
  'on portable Unix editions the private local store and registration reject loose permissions',
  { skip: process.platform === 'darwin' || !process.getuid },
  async (t) => {
    const { app, login, config, page, post } = await setup(t, { realFiles: true })
    const account = await login()
    await page(account)
    const entries = await readdir(app.directory)
    assert.equal(entries.filter((n) => n.endsWith('.key')).length, 1)
    await app.start()
    assert.deepEqual((await post('status')).accounts, [account])
    await chmod(config, 0o644)
    await app.start()
    assert.equal((await post('status')).error, 'storage')
    assert.equal((await app.post('status')).sourceProviders, undefined)
  },
)

test('abandoning a new sign-in before the first page leaves only a non-reusable identity binding', async (t) => {
  const { app, mock, post, start, poll, callback, login, page, registry } = await setup(t)
  const account = await login()
  const [record] = await registry.load()
  assert.deepEqual(Object.keys(record).sort(), ['binding', 'id'])
  await app.start()
  assert.deepEqual((await post('status')).accounts, [])
  assert.equal((await page(account)).error, 'expired')
  assert.equal(mock.refreshes, 0)
  mock.identity = 'B'
  const wrong = await start('google', mailScopes, account.id)
  await callback(wrong)
  assert.equal((await poll(wrong)).error, 'wrong_account')
  mock.identity = 'A'
  assert.deepEqual(await login('google', mailScopes, account.id), account)
  assert.equal((await page(account)).http, 200)
  await app.start()
  assert.deepEqual((await post('status')).accounts, [account])
})

test('a provider repeating the same page cursor requests a restart even though ciphertext is randomized', async (t) => {
  const { mock, login, page } = await setup(t)
  const account = await login()
  const { next } = await page(account)
  mock.read = async ({ cursor }) => ({ items: [], next: cursor })
  assert.equal((await page(account, 'mail', next)).error, 'invalid_input')
})

test('unclaimed staging expires even in a long-running application', async (t) => {
  const { mock, login, page, post } = await setup(t)
  const account = await login()
  const future = Date.now() + 600_001
  t.mock.method(Date, 'now', () => future)
  assert.equal((await page(account)).error, 'expired')
  assert.deepEqual((await post('status')).accounts, [])
  assert.equal(mock.refreshes, 0)
  assert.equal(mock.pages.length, 0)
})

test('access tokens stay in memory while a claimed refresh grant survives an offline relaunch', async (t) => {
  const { login, page, registry } = await setup(t)
  const account = await login()
  await page(account)
  const [record] = await registry.load()
  assert.equal(record.id, account.id)
  assert.match(record.refresh, /^fixture-refresh-/)
  assert.equal(record.access, undefined)
  assert.equal(record.stagedUntil, undefined)
})

test('an app registration change blocks further reads but allows local disconnect', async (t) => {
  const { login, page, post, config, app, mock } = await setup(t)
  const account = await login()
  await page(account)
  await writeFile(
    config,
    JSON.stringify({ google: { ...registration.google, clientId: 'new.apps.googleusercontent.com' } }),
  )
  await app.start()
  assert.equal((await page(account)).error, 'expired')
  assert.equal(mock.refreshes, 0)
  assert.equal((await post('disconnect', { accountId: account.id })).http, 200)
  assert.deepEqual((await post('status')).accounts, [])
})
