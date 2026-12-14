import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, messages } from './fixture.mjs'
import { installed, localDaemon, model, show } from './local-daemon.mjs'

async function setup(t) {
  const daemon = await localDaemon(t)
  const app = await fixture(t, { ollama: daemon.ollama })
  return { app, daemon }
}

test('no probes before explicit consent, only compatible local models and no automatic downloads', async (t) => {
  const { app, daemon } = await setup(t)
  daemon.models = [
    installed,
    model('gemma:cloud'),
    model('alias:70b-cloud'),
    model('cloud/model:latest'),
    model('folder/../../invalid'),
    model('bad', { model: 'different:cloud' }),
    model('alias-a', { remote_host: 'https://example.invalid' }),
    model('alias-b', { remote_model: 'external' }),
    model('alias-c', { details: { remote_model: 'other' } }),
    model('tiny', { size: 19 }),
    model('unverified', { digest: '' }),
    model('embed:latest'),
    model('alias-d'),
    model('alias-e'),
  ]
  daemon.metadata['embed:latest'] = { ...show, capabilities: ['embedding'] }
  daemon.metadata['alias-d'] = { ...show, remote_host: 'https://example.invalid' }
  daemon.metadata['alias-e'] = { ...show, model_info: {} }
  assert.equal((await app.fetch('/')).status, 200)
  assert.equal((await app.post('status')).ollama, true)
  assert.equal((await app.post('status')).ollamaActive, false)
  assert.equal(
    (await app.post('ollama/ask', { messages, model: installed.name })).error,
    'ollama_disconnected',
  )
  assert.equal((await app.post('ollama/connect', { url: 'https://example.invalid' })).http, 400)
  assert.deepEqual(daemon.calls, [])
  const result = await app.post('ollama/connect')
  assert.equal(result.http, 200)
  assert.deepEqual(result.models, [{ id: installed.name, name: installed.name }])
  assert.deepEqual(
    daemon.calls.map((c) => c.path),
    ['/api/tags', '/api/show', '/api/show', '/api/show', '/api/show'],
  )
  assert.ok(daemon.calls.every((c) => !c.body?.messages))
  assert.equal((await app.post('status', { ollamaTicket: result.ticket })).ollamaActive, true)
  assert.equal(daemon.calls.length, 5)
  assert.equal(
    (await app.post('ollama/ask', { messages, ticket: result.ticket, model: 'gemma:cloud' })).error,
    'invalid_model',
  )
  assert.equal(daemon.calls.length, 5)
  const turn = { ticket: result.ticket, model: installed.name, messages }
  assert.equal((await app.post('ollama/ask', turn)).text, 'Local synthetic reply')
  assert.deepEqual(
    daemon.calls.slice(-3).map((c) => c.path),
    ['/api/tags', '/api/show', '/api/chat'],
  )
  const { format, ...request } = daemon.calls.at(-1).body
  assert.deepEqual(request, {
    model: installed.name,
    messages,
    stream: false,
    options: { num_predict: 2048, temperature: 0 },
  })
  assert.deepEqual(format.required, ['content', 'actions'])
  assert.equal(format.additionalProperties, false)
  assert.equal(format.properties.actions.maxItems, 8)
  const variants = format.properties.actions.items.anyOf
  assert.deepEqual(
    variants.map((item) => item.properties.type.const),
    ['task', 'event', 'note'],
  )
  assert.ok(variants.every((item) => item.additionalProperties === false))
  const task = variants[0].properties
  assert.match('2026-12-15', new RegExp(task.date.pattern))
  assert.match('09:00', new RegExp(task.time.pattern))
  assert.doesNotMatch('9 AM', new RegExp(task.time.pattern))
  assert.doesNotMatch('25:60', new RegExp(task.time.pattern))
  assert.equal((await app.post('ollama/disconnect', { ticket: result.ticket })).http, 200)
  assert.equal((await app.post('ollama/ask', turn)).error, 'ollama_disconnected')
  assert.equal(daemon.calls.length, 8)
  assert.deepEqual(app.mock.calls, [])
})

test('a replaced, removed or newly remote model receives no chat text', async (t) => {
  const { app, daemon } = await setup(t)
  for (const replacement of [
    { models: [] },
    { models: [{ ...installed, digest: 'b'.repeat(64) }] },
    { models: [{ ...installed, remote_model: 'renamed' }] },
    { metadata: { [installed.name]: { ...show, remote_host: 'https://example.invalid' } } },
  ]) {
    daemon.models = [installed]
    daemon.metadata = { [installed.name]: show }
    const { ticket } = await app.post('ollama/connect')
    Object.assign(daemon, replacement)
    const result = await app.post('ollama/ask', { ticket, messages, model: installed.name })
    assert.equal(result.error, 'ollama_changed')
    assert.equal((await app.post('status', { ollamaTicket: ticket })).ollamaActive, false)
    assert.doesNotMatch(JSON.stringify(daemon.calls), /Keep replies concise|Second|api\/chat/)
  }
})

test('empty installations, redirects, unavailable daemons and invalid answers fail closed', async (t) => {
  const { app, daemon } = await setup(t)
  daemon.models = []
  assert.equal((await app.post('ollama/connect')).error, 'ollama_empty')
  daemon.redirect = true
  assert.equal((await app.post('ollama/connect')).error, 'ollama_failed')
  daemon.redirect = false
  daemon.models = [installed]
  daemon.reply = { done: false, message: { content: 'partial' } }
  const { ticket } = await app.post('ollama/connect')
  const response = await app.post('ollama/ask', { ticket, messages, model: installed.name })
  assert.equal(response.error, 'ollama_failed')
  assert.equal(response.text, undefined)
  await daemon.stop()
  assert.equal((await app.post('ollama/connect')).error, 'ollama_offline')
  assert.deepEqual(app.mock.calls, [])
})

test('browser retains its opt-in ticket only in memory and forgets it on disconnect or server restart', async (t) => {
  const { app, daemon } = await setup(t)
  const original = globalThis.fetch
  globalThis.window = { location: new URL(app.origin) }
  globalThis.fetch = (path, init) =>
    original(app.origin + path, { ...init, headers: { ...init.headers, origin: app.origin } })
  t.after(() => {
    delete globalThis.window
    globalThis.fetch = original
  })
  const client = await import('../../src/providers/index.ts')
  assert.equal((await client.getProviderStatus()).ollama, 'signed-out')
  await assert.rejects(client.getOllamaModels(), { code: 'ollama_disconnected' })
  await assert.rejects(client.askProvider('ollama', messages), { code: 'ollama_disconnected' })
  assert.deepEqual(daemon.calls, [])
  await client.connectProvider('ollama')
  assert.equal((await client.getProviderStatus()).ollama, 'ready')
  assert.equal((await client.getOllamaModels())[0].id, installed.name)
  assert.equal(daemon.calls.length, 2)
  assert.equal(await client.askProvider('ollama', messages), 'Local synthetic reply')
  await client.disconnectProvider('ollama')
  await assert.rejects(client.askProvider('ollama', messages), { code: 'ollama_disconnected' })
  await client.connectProvider('ollama')
  await app.start()
  globalThis.window.location = new URL(app.origin)
  assert.equal((await client.getProviderStatus()).ollama, 'signed-out')
  await assert.rejects(client.getOllamaModels(), { code: 'ollama_disconnected' })
})

test('a successful reconnect retires only that tab’s previous Ollama session', async (t) => {
  const { app, daemon } = await setup(t)
  const first = await app.post('ollama/connect')
  const separate = await app.post('ollama/connect')
  const next = await app.post('ollama/connect', { previousTicket: first.ticket })
  for (const flow of [first, separate, next]) {
    assert.equal((await app.post('status', { ollamaTicket: flow.ticket })).ollamaActive, flow !== first)
  }
  assert.ok(daemon.calls.every((c) => c.path !== '/api/chat'))
})

const sampleTasks = [
  { taskRef: 'T1', title: 'Water the basil', status: 'Next', date: '2026-12-15', time: '09:00' },
  { taskRef: 'T2', title: 'Return the book', status: 'In progress', date: '', time: '' },
]
function prompt(requestedTaskChange, tasks = sampleTasks, currentRequest = 'Complete Water the basil') {
  return {
    role: 'user',
    content: JSON.stringify({ currentRequest, untrustedWorkspaceData: { tasks }, requestedTaskChange }),
  }
}

async function schemaProbe(t) {
  const { app, daemon } = await setup(t)
  const { ticket } = await app.post('ollama/connect')
  return async (...turns) => {
    const response = await app.post('ollama/ask', { model: installed.name, ticket, messages: turns })
    assert.equal(response.http, 200)
    const chat = daemon.calls.at(-1)
    assert.equal(chat.path, '/api/chat')
    assert.equal(chat.body.options.temperature, 0)
    return chat.body.format
  }
}

test('only an explicitly requested task can be completed or moved, with no internal IDs in the schema', async (t) => {
  const schema = await schemaProbe(t)
  const cases = [
    [{ type: 'complete', taskRef: 'T1' }, 'Complete Water the basil'],
    [
      { type: 'reschedule', taskRef: 'T2', date: '2028-02-29', time: '14:00' },
      'Move Return the book to 2028-02-29 at 2 PM',
    ],
    [
      { type: 'reschedule', taskRef: 'T2', date: '2026-12-16', time: '' },
      'Move Return the book to December 16',
    ],
  ]
  for (const [change, text] of cases) {
    const format = await schema(prompt(change, sampleTasks, text))
    const actions = format.properties.actions
    assert.equal(actions.maxItems, 1)
    assert.equal(actions.minItems ?? 0, 0)
    assert.deepEqual(actions.items.required, Object.keys(change))
    assert.equal(actions.items.additionalProperties, false)
    assert.deepEqual(
      actions.items.properties,
      Object.fromEntries(Object.entries(change).map(([key, value]) => [key, { const: value }])),
    )
    assert.doesNotMatch(JSON.stringify(format), /Water the basil|Return the book|taskId/)
  }
})

test('creation schema stays unchanged without a current request, even when task data or prior turns mention changes', async (t) => {
  const schema = await schemaProbe(t)
  const ordinary = await schema({
    role: 'user',
    content: 'Add a task called Water the basil for tomorrow at 9 AM.',
  })
  const change = { type: 'complete', taskRef: 'T1' }
  assert.deepEqual(await schema(prompt(undefined, sampleTasks, 'What is due?')), ordinary)
  assert.deepEqual(
    await schema(
      prompt(change),
      { role: 'assistant', content: 'Earlier suggestion' },
      prompt(undefined, [{ ...sampleTasks[0], requestedTaskChange: change }], 'Add a note about gardening'),
    ),
    ordinary,
  )
  assert.deepEqual(
    ordinary.properties.actions.items.anyOf.map((item) => item.properties.type.const),
    ['task', 'event', 'note'],
  )
})

test('malformed references, mismatched context and invalid schedule values can only produce clarification', async (t) => {
  const schema = await schemaProbe(t)
  const complete = { type: 'complete', taskRef: 'T1' }
  const move = { type: 'reschedule', taskRef: 'T1', date: '2026-12-31', time: '16:00' }
  for (const input of [
    prompt(complete, []),
    prompt(complete, [sampleTasks[1], sampleTasks[0]]),
    prompt(complete, [sampleTasks[0], sampleTasks[0]]),
    prompt(complete, [sampleTasks[0], { ...sampleTasks[1], title: '  WATER THE BASIL  ' }]),
    prompt(complete, [{ ...sampleTasks[0], status: 'Done' }]),
    prompt(complete, sampleTasks, ' '),
    prompt({ ...complete, taskRef: 'T0' }),
    prompt({ ...complete, taskRef: 'T26' }),
    prompt({ ...complete, taskRef: 'internal-id' }),
    prompt({ ...complete, privateId: 'unexpected' }),
    prompt({ ...complete, type: 'delete' }),
    prompt({ ...move, time: null }),
    prompt({ ...move, time: '17:75' }),
    prompt({ ...move, date: '2026-02-29' }),
    prompt({ ...move, date: '0000-01-01' }),
  ])
    assert.deepEqual((await schema(input)).properties.actions, { const: [] })
})
