import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { desktopSession } from '../desktop.mjs'

const id = () => randomBytes(32).toString('base64url')
async function windowFor(t) {
  const desktop = desktopSession()
  const app = await fixture(t, { desktop })
  const launch = await app.fetch(desktop.entry)
  assert.equal(launch.status, 303)
  assert.equal(launch.headers.get('location'), '/')
  const cookie = launch.headers.get('set-cookie')
  assert.match(cookie, /^hq_app=[a-zA-Z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict$/)
  const session = { cookie: cookie.split(';')[0] }
  return { app, desktop, session, post: (route, body) => app.post(route, body, session) }
}
test('the Mac window launch ticket is single use and the app context expires on quit', async (t) => {
  const { app, desktop, session, post } = await windowFor(t)
  assert.equal((await app.fetch(desktop.entry)).status, 403)
  assert.equal((await app.fetch('/')).status, 403)
  assert.equal((await app.post('status')).http, 403)
  assert.equal((await app.fetch('/', { headers: session })).status, 200)
  assert.equal((await post('status')).http, 200)
  const other = await windowFor(t)
  assert.equal((await other.app.post('status', {}, session)).http, 403)
  assert.equal((await other.app.fetch(desktop.entry)).status, 403)
})
test('system browser can complete the ChatGPT redirect but only original app can finish', async (t) => {
  const { app, post } = await windowFor(t)
  const { state, binding } = await post('connect')
  const { id } = await post('desktop/start', { provider: 'chatgpt', state })
  const open = '/desktop/open/' + id
  const start = await app.fetch(open)
  assert.equal(start.status, 303)
  app.mock.auth = new URL(start.headers.get('location')).searchParams
  assert.equal(app.mock.auth.get('state'), state)
  assert.equal((await app.fetch(open)).status, 403)
  assert.equal((await post('desktop/poll', { id })).pending, true)
  assert.equal(await app.callback({ state }), '/desktop/return')
  assert.equal((await app.post('desktop/poll', { id })).http, 403)
  assert.equal((await app.post('finish', { state, binding })).http, 403)
  const result = await post('desktop/poll', { id })
  assert.deepEqual(result.result, { hq_callback: state })
  assert.equal((await post('desktop/poll', { id })).http, 400)
  assert.equal((await post('finish', { state, binding })).http, 200)
  assert.equal((await post('status')).status, 'ready')
})
test('OpenRouter handoff validates state and single-use codes and supports cancellation', async (t) => {
  const { app, post } = await windowFor(t)
  const state = id(),
    challenge = id()
  const start = () => post('desktop/start', { provider: 'openrouter', state, challenge })
  const first = await start()
  const second = await start()
  assert.equal((await app.fetch('/desktop/open/' + first.id)).status, 403)
  assert.equal((await post('desktop/cancel', { id: first.id })).http, 400)
  const open = await app.fetch('/desktop/open/' + second.id)
  const url = new URL(open.headers.get('location'))
  assert.equal(url.origin, 'https://openrouter.ai')
  assert.equal(url.searchParams.get('code_challenge'), challenge)
  const path = '/desktop/router/' + second.id
  assert.equal(url.searchParams.get('callback_url'), app.origin + path)
  assert.equal((await app.fetch(path + '?state=' + id() + '&code=mock')).status, 400)
  assert.equal((await app.fetch(path + '?state=' + state + '&code=a&code=b')).status, 400)
  assert.equal(
    (await app.fetch(path + '?state=' + state + '&code=mock')).headers.get('location'),
    '/desktop/return',
  )
  assert.equal((await app.fetch(path + '?state=' + state + '&code=other')).status, 403)
  assert.deepEqual((await post('desktop/poll', { id: second.id })).result, { state, code: 'mock' })
  const third = await start()
  assert.equal((await post('desktop/cancel', { id: third.id })).http, 200)
  assert.equal((await app.fetch('/desktop/open/' + third.id)).status, 403)
})
test('desktop login stops accepting browser responses after ten minutes', async (t) => {
  const { app, post } = await windowFor(t)
  const state = id()
  const started = await post('desktop/start', { provider: 'openrouter', state, challenge: id() })
  const future = Date.now() + 600000
  t.mock.method(Date, 'now', () => future)
  assert.equal((await app.fetch('/desktop/open/' + started.id)).status, 403)
  assert.equal((await post('desktop/poll', { id: started.id })).http, 400)
})
test('other builds do not expose desktop login routes', async (t) => {
  const app = await fixture(t)
  assert.equal(
    (await app.post('desktop/start', { provider: 'openrouter', state: id(), challenge: id() })).http,
    404,
  )
})
