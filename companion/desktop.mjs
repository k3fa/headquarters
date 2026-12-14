// Mac-only launch and OAuth handoff. The default browser never receives the
// web view's app cookie, PKCE verifier, account binding or workspace.
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCompanion } from './server.mjs'
import { Fault } from './openai.mjs'

const launchId = () => randomBytes(32).toString('base64url')
const secret = /^[A-Za-z0-9_-]{43}$/
const lifetime = 600_000
const fail = () => {
  throw new Fault('login_failed', 400)
}
function redirect(res, location) {
  res.writeHead(303, { Location: location })
  res.end()
  return true
}
export function desktopSession() {
  let ticket = launchId()
  const cookie = 'hq_app=' + launchId()
  // One foreground login at a time. A cancelled or superseded flow can no
  // longer deliver a result to this window, even if its browser tab remains.
  let pending
  function api(route, body) {
    if (route === 'desktop/start') {
      const { provider, state, challenge } = body
      if (!['openrouter', 'chatgpt'].includes(provider) || typeof state !== 'string' || !secret.test(state))
        fail()
      if (provider === 'openrouter' && (typeof challenge !== 'string' || !secret.test(challenge))) fail()
      const id = launchId()
      pending = { id, provider, state, challenge, expires: Date.now() + lifetime }
      return { id }
    }
    if (!pending || pending.id !== body.id || Date.now() >= pending.expires) fail()
    if (route === 'desktop/cancel') {
      pending = undefined
      return {}
    }
    if (route !== 'desktop/poll') fail()
    if (!pending.result) return { pending: true }
    const result = pending.result
    pending = undefined
    return { result }
  }
  function handle(req, res, url, accounts) {
    const get = req.method === 'GET'
    if (get && ticket && url.pathname === '/desktop/' + ticket && !url.search) {
      ticket = undefined
      res.setHeader('Set-Cookie', cookie + '; Path=/; HttpOnly; SameSite=Strict')
      return redirect(res, '/')
    }
    if (pending && pending.expires <= Date.now()) pending = undefined
    if (get && pending && !pending.opened && !url.search && url.pathname === '/desktop/open/' + pending.id) {
      pending.opened = true
      if (pending.provider === 'chatgpt') {
        if (!accounts) fail()
        return redirect(res, accounts.authorize(pending.state))
      }
      const router = new URL('https://openrouter.ai/auth')
      router.search = new URLSearchParams({
        callback_url: url.origin + '/desktop/router/' + pending.id,
        code_challenge: pending.challenge,
        code_challenge_method: 'S256',
        state: pending.state,
        key_label: 'Headquarters',
        expiration: '1-day',
      }).toString()
      return redirect(res, router.href)
    }
    if (get && pending?.opened && !pending.result) {
      const query = url.searchParams
      if (url.pathname === '/auth/callback' && pending.provider === 'chatgpt') {
        if (!accounts || query.get('state') !== pending.state) fail()
        pending.result = { hq_callback: accounts.callback(query) }
        return redirect(res, '/desktop/return')
      }
      if (url.pathname === '/desktop/router/' + pending.id && pending.provider === 'openrouter') {
        if (query.has('error')) pending.result = { error: 'cancelled' }
        else {
          const code = query.get('code')
          if (
            !code ||
            code.length > 4096 ||
            query.getAll('code').length !== 1 ||
            query.getAll('state').length !== 1 ||
            query.get('state') !== pending.state
          )
            fail()
          pending.result = { state: pending.state, code }
        }
        return redirect(res, '/desktop/return')
      }
    }
    if (get && url.pathname === '/desktop/return' && !url.search) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Return to the Headquarters app to finish signing in. You can close this tab.')
      return true
    }
    if (
      !req.headers.cookie?.split(/;\s*/).includes(cookie) ||
      url.pathname.startsWith('/auth/') ||
      url.pathname.startsWith('/desktop/')
    )
      throw new Fault('forbidden', 403)
    return false
  }
  return { entry: '/desktop/' + ticket, api, handle }
}

async function launch() {
  const desktop = desktopSession()
  const directory = join(homedir(), 'Library', 'Application Support', 'Headquarters', 'Provider')
  const server = await createCompanion({ desktop, directory })
  function quit() {
    server.close(() => process.exit(0))
    server.closeAllConnections()
    setTimeout(() => process.exit(0), 1000).unref()
  }
  process.once('SIGTERM', quit)
  process.stdin.on('end', quit)
  process.stdin.resume()
  server.once('error', (error) => {
    process.stdout.write(error.code === 'EADDRINUSE' ? 'BUSY\n' : 'ERROR\n', () => process.exit(1))
  })
  server.listen(4317, '127.0.0.1', () => process.stdout.write('http://127.0.0.1:4317' + desktop.entry + '\n'))
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  launch().catch(() => process.stdout.write('ERROR\n', () => process.exit(1)))
}
