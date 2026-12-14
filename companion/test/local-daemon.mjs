import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { createOllama } from '../ollama.mjs'

const name = 'test-model:latest'
export const installed = {
  name,
  model: name,
  size: 1_500_000_000,
  digest: 'a'.repeat(64),
  details: { format: 'gguf', family: 'local' },
}
export const show = {
  details: { format: 'gguf' },
  capabilities: ['completion'],
  model_info: { 'general.architecture': 'local' },
}
export function model(id, overrides = {}) {
  return { ...installed, model: id, name: id, ...overrides }
}

// A real loopback HTTP exchange on a temporary test port. Assert the target
// before redirecting the transport, so the tests never query a user's daemon.
export async function localDaemon(t) {
  const local = { calls: [], models: [installed], metadata: { [name]: show } }
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk.toString('utf8')
    const body = raw ? JSON.parse(raw) : undefined
    local.calls.push({ path: req.url, method: req.method, body })
    res.setHeader('Content-Type', 'application/json')
    if (local.redirect) {
      res.writeHead(302, { Location: 'https://example.invalid' })
      res.end()
      return
    }
    if (req.url === '/api/tags') res.end(JSON.stringify({ models: local.models }))
    else if (req.url === '/api/show') res.end(JSON.stringify(local.metadata[body.model] ?? {}))
    else if (req.url === '/api/chat')
      res.end(
        JSON.stringify(
          local.reply ?? {
            model: body.model,
            done: true,
            message: { role: 'assistant', content: 'Local synthetic reply', thinking: 'private thought' },
          },
        ),
      )
    else {
      res.statusCode = 404
      res.end('{}')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  local.stop = async () => {
    if (server.listening)
      await new Promise((resolve) => {
        server.close(resolve)
        server.closeAllConnections()
      })
  }
  t.after(local.stop)
  local.ollama = createOllama((options, respond) => {
    assert.equal(options.hostname, '127.0.0.1')
    assert.equal(options.port, 11434)
    assert.equal(options.agent, false)
    assert.equal(options.family, 4)
    assert.equal(options.headers.Authorization, undefined)
    assert.ok(['/api/tags', '/api/show', '/api/chat'].includes(options.path))
    return request({ ...options, port }, respond)
  })
  return local
}
