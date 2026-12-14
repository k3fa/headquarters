#!/usr/bin/env node
/** Single-user companion. No runtime packages, shell execution or external bind. */
import { spawn } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAccounts } from './accounts.mjs'
import { Fault } from './openai.mjs'
import { createOllama } from './ollama.mjs'
import { createSources, sourceFields } from './sources.mjs'

const THIS = fileURLToPath(import.meta.url)
const HOST = '127.0.0.1'
const PORT = 4317
const SERVICE = 'headquarters-v1'
const PREFIX = '/api/headquarters/'
const MAX_BYTES = 400_000
const MIME = new Map(
  Object.entries({
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.webmanifest': 'application/manifest+json',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.webp': 'image/webp',
    '.jpg': 'image/jpeg',
    '.txt': 'text/plain; charset=utf-8',
    '.zip': 'application/zip',
  }),
)
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "connect-src 'self' https://openrouter.ai",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'none'",
].join('; ')

function headers(res) {
  res.setHeader('Content-Security-Policy', POLICY)
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  res.setHeader('Cache-Control', 'no-store')
}

function respond(res, status, result) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ service: SERVICE, ...result }))
}

function redirect(res, location) {
  res.writeHead(303, { Location: location })
  res.end()
}

const invalid = (status = 400) => new Fault('invalid_input', status)
const denied = () => new Fault('forbidden', 403)
const missing = () => new Fault('unsupported', 404)
function validateOrigin(req, origin) {
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin') throw denied()
  if (req.method !== 'POST' || req.headers.origin !== origin || req.headers['x-headquarters'] !== SERVICE)
    throw denied()
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type'] ?? '') ||
    req.headers['content-encoding']
  )
    throw invalid(415)
}

async function parseBody(req) {
  if (Number(req.headers['content-length']) > MAX_BYTES) throw invalid(413)
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > MAX_BYTES) throw invalid(413)
    chunks.push(chunk)
  }
  try {
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
    if (body && typeof body === 'object' && !Array.isArray(body)) return body
  } catch {
    /* Never echo malformed input. */
  }
  throw invalid()
}

function validateMessages(messages) {
  if (
    !Array.isArray(messages) ||
    !messages.length ||
    messages.length > 128 ||
    messages.at(-1)?.role !== 'user' ||
    messages.some(
      (message) =>
        !['user', 'assistant', 'system'].includes(message?.role) ||
        typeof message.content !== 'string' ||
        !message.content.trim() ||
        Object.keys(message).some((k) => !['role', 'content'].includes(k)),
    ) ||
    messages.reduce((size, message) => size + message.content.length, 0) > 96_000
  )
    throw invalid()
}

const fields = {
  ...sourceFields,
  'desktop/start': ['provider', 'state', 'challenge'],
  'desktop/poll': ['id'],
  'desktop/cancel': ['id'],
  status: ['ollamaTicket'],
  'ollama/connect': ['previousTicket'],
  'ollama/ask': ['ticket', 'model', 'messages'],
  'ollama/disconnect': ['ticket'],
  connect: ['accountId'],
  finish: ['state', 'binding'],
  disconnect: ['accountId'],
  forget: ['accountId'],
  models: ['accountId'],
  ask: ['accountId', 'model', 'messages'],
}
async function api(req, res, route, origin, accounts, ollama, desktop, sources) {
  validateOrigin(req, origin)
  if (!Object.hasOwn(fields, route)) throw missing()
  const body = await parseBody(req)
  if (Object.keys(body).some((key) => !fields[route].includes(key))) throw invalid()
  if (route.startsWith('desktop/')) {
    if (!desktop) throw missing()
    return desktop.api(route, body)
  }
  const controller = new AbortController()
  res.once('close', () => {
    if (!res.writableFinished) controller.abort()
  })
  if (route.startsWith('sources/')) {
    if (!sources) throw new Fault('storage', 503)
    return sources.api(route, body, origin, controller.signal)
  }
  if (!accounts && route !== 'status' && !route.startsWith('ollama/')) throw new Fault('unsupported', 503)
  const { accountId } = body
  if (
    accountId !== undefined &&
    !(accountId === 'new' && route === 'connect') &&
    (typeof accountId !== 'string' || !/^[0-9a-f-]{36}$/.test(accountId))
  )
    throw invalid()
  switch (route) {
    case 'status':
      return {
        ...(accounts?.status() ?? { status: 'unsupported', accounts: [] }),
        ...(sources?.providers.length ? { sourceProviders: sources.providers } : {}),
        ollama: true,
        ollamaActive: ollama.active(body.ollamaTicket),
      }
    case 'ollama/connect':
      return ollama.connect(controller.signal, body.previousTicket)
    case 'ollama/disconnect':
      return ollama.disconnect(body.ticket)
    case 'ollama/ask':
      validateMessages(body.messages)
      return ollama.ask(body, controller.signal)
    case 'connect':
      return accounts.connect(origin, accountId)
    case 'finish':
      return accounts.finish(body.state, body.binding)
    case 'forget':
    case 'disconnect':
      return accounts.disconnect(accountId, route === 'forget')
    case 'models':
      return accounts.models(accountId, controller.signal)
    case 'ask':
      validateMessages(body.messages)
      if (body.model !== undefined && (typeof body.model !== 'string' || body.model.length > 200))
        throw invalid()
      return accounts.ask(body, controller.signal)
  }
}

async function staticFile(req, res, pathname, root) {
  const name = pathname === '/' ? 'index.html' : pathname.slice(1)
  const type = MIME.get(extname(name))
  if (
    !type ||
    !/^[a-zA-Z0-9_@-][a-zA-Z0-9_@./-]*$/.test(name) ||
    name.split('/').some((part) => !part || part.startsWith('.'))
  )
    throw missing()
  let file
  try {
    file = await realpath(join(root, name))
    if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) throw missing()
  } catch {
    throw missing()
  }
  if (pathname.startsWith('/assets/')) res.setHeader('Cache-Control', 'private, max-age=31536000, immutable')
  res.writeHead(200, { 'Content-Type': type })
  res.end(req.method === 'HEAD' ? undefined : await readFile(file))
}

export async function createCompanion({
  dist = join(dirname(THIS), '..', 'dist'),
  directory = join(homedir(), '.config', 'headquarters'),
  provider,
  desktop,
  ollama = createOllama(),
  sourceOptions,
} = {}) {
  const root = await realpath(dist)
  if (!(await stat(join(root, 'index.html'))).isFile()) throw missing()
  const accounts = await createAccounts(directory, provider).catch(() => null)
  const sources = await createSources(directory, { openBrowser, ...sourceOptions }).catch(() => null)
  const server = createServer({ headersTimeout: 8_000, requestTimeout: 15_000 }, async (req, res) => {
    headers(res)
    try {
      const host = HOST + ':' + server.address().port
      const origin = 'http://' + host
      if (
        req.headers.host !== host ||
        req.headersDistinct.host?.length !== 1 ||
        req.socket.remoteAddress !== HOST ||
        !req.url.startsWith('/') ||
        req.url.startsWith('//') ||
        req.url.includes('\\')
      )
        throw denied()
      const url = new URL(req.url, origin)
      if (url.origin !== origin || url.pathname !== req.url.split('?')[0]) throw denied()
      // The external browser can deliver only a PKCE callback and see a
      // static receipt. Every source API remains behind the app session.
      if (req.method === 'GET' && sources) {
        const callback = /^\/sources\/(google|microsoft)\/callback$/.exec(url.pathname)
        if (callback) {
          sources.callback(callback[1], url.searchParams)
          return redirect(res, '/sources/return')
        }
        if (url.pathname === '/sources/return' && !url.search) {
          res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Return to the Headquarters app to finish signing in. You can close this tab.')
          return
        }
      }
      if (desktop?.handle(req, res, url, accounts)) return
      if (url.pathname.startsWith(PREFIX)) {
        if (url.search) throw invalid()
        const data = await api(
          req,
          res,
          url.pathname.slice(PREFIX.length),
          origin,
          accounts,
          ollama,
          desktop,
          sources,
        )
        respond(res, 200, data)
        return
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw invalid(405)
      if (url.pathname === '/auth/start') {
        if (
          !accounts ||
          req.method !== 'GET' ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
          url.searchParams.getAll('state').length !== 1
        )
          throw denied()
        return redirect(res, accounts.authorize(url.searchParams.get('state')))
      }
      if (url.pathname === '/auth/callback') {
        if (req.method !== 'GET') throw denied()
        let state
        try {
          state = accounts?.callback(url.searchParams)
        } catch {
          /* Strip even invalid codes from the URL. */
        }
        return redirect(res, '/?hq_callback=' + (state ?? 'expired'))
      }
      await staticFile(req, res, url.pathname, root)
    } catch (error) {
      if (res.headersSent) {
        res.destroy()
        return
      }
      if (error instanceof Fault) respond(res, error.status, { error: error.code })
      else respond(res, 502, { error: error.name === 'TimeoutError' ? 'timeout' : 'unavailable' })
    }
  })
  server.maxConnections = 64
  server.on('close', () => {
    sources?.close()
    accounts?.close()
    ollama.close()
  })
  return server
}

function openBrowser(url) {
  // Fixed launcher and URL only. No shell, arbitrary URLs or arguments from the UI.
  const [command, args] =
    process.platform === 'darwin'
      ? ['/usr/bin/open', [url]]
      : process.platform === 'win32'
        ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]]
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

async function main() {
  const server = await createCompanion()
  server.on('error', (error) => {
    console.error(
      error.code === 'EADDRINUSE'
        ? 'Port 4317 is busy. Close the other local server and try again.'
        : 'Could not start the local server.',
    )
    process.exitCode = 1
  })
  server.listen(PORT, HOST, () => {
    const origin = 'http://' + HOST + ':' + PORT + '/'
    console.log('Headquarters is running at ' + origin + '\nPress Control-C to stop.')
    if (process.argv.includes('--open'))
      openBrowser(origin).catch(() => console.warn('Open the address above in your browser.'))
  })
}

if (process.argv[1] && resolve(process.argv[1]) === THIS) {
  main().catch(() => {
    console.error('Headquarters needs its dist folder. Restore the release files or run npm run build.')
    process.exitCode = 1
  })
}
