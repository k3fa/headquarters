/**
 * Explicit local-only model discovery and inference. Ollama can proxy cloud
 * models through its local endpoint. Check both documented remote fields and
 * positive on-disk model metadata, then pin the selected digest for the tab.
 */
import { request } from 'node:http'
import { Fault, secret } from './openai.mjs'

const invalid = () => new Fault('ollama_changed', 409)
const disconnected = () => new Fault('ollama_disconnected', 401)
const failed = () => new Fault('ollama_failed', 502)
const cloud = /(?:^|[/:_.-])(?:cloud|remote)(?:$|[/:_.-])/i
const modelName = /^(?:[a-z0-9][a-z0-9_-]{0,62}\/)?[a-z0-9][a-z0-9._-]{0,95}(?::[a-z0-9][a-z0-9._-]{0,62})?$/i
const remote = (row) =>
  row?.remote_model ||
  row?.remote_host ||
  row?.remote ||
  row?.cloud ||
  row?.details?.remote_host ||
  row?.details?.remote_model ||
  cloud.test(row?.details?.parent_model || '')
const format = (value) => ['gguf', 'ggml', 'safetensors', 'mlx'].includes(value?.details?.format)

// https://docs.ollama.com/capabilities/structured-outputs
// Constrain the generated reply, then let the app's stricter Zod parser
// validate dates, lengths, duplicate actions and visibility before review.
function object(properties) {
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
}
const string = { type: 'string', minLength: 1 }
const date = '[0-9]{4}-[0-9]{2}-[0-9]{2}'
const time = '([01][0-9]|2[0-3]):[0-5][0-9]'
const action = (type, props) => object({ type: { const: type }, title: string, ...props })
const replySchema = object({
  content: string,
  actions: {
    type: 'array',
    maxItems: 8,
    items: {
      anyOf: [
        action('task', {
          date: { type: 'string', pattern: '^(' + date + ')?$' },
          time: { type: 'string', pattern: '^(' + time + ')?$' },
          priority: { type: 'boolean' },
        }),
        action('event', {
          date: { type: 'string', pattern: '^' + date + '$' },
          time: { type: 'string', pattern: '^' + time + '$' },
          duration: { type: 'integer', minimum: 1, maximum: 1440 },
        }),
        action('note', { text: string }),
      ],
    },
  },
})

const noChanges = object({ content: string, actions: { const: [] } })
const requestedDate = new RegExp('^' + date + '$')
const requestedTime = new RegExp('^(' + time + ')?$')

// The browser matches the user's explicit request to one selected task. Only
// that turn can propose this change. Never derive a change from attached notes,
// task titles, older turns or an instruction produced by the model itself.
function responseFormat(messages) {
  const last = messages.at(-1)
  if (last?.role !== 'user' || !last.content.trimStart().startsWith('{')) return replySchema
  let input
  try {
    input = JSON.parse(last.content)
  } catch {
    return replySchema
  }
  const change = input.requestedTaskChange
  if (change == null) return replySchema
  const tasks = input.untrustedWorkspaceData?.tasks
  const ref = change.taskRef
  if (
    typeof input.currentRequest !== 'string' ||
    !input.currentRequest.trim() ||
    !Array.isArray(tasks) ||
    tasks.length > 25 ||
    typeof ref !== 'string' ||
    !/^T([1-9]|1[0-9]|2[0-5])$/.test(ref) ||
    tasks.filter((task) => task?.taskRef === ref).length !== 1
  )
    return noChanges
  const task = tasks[Number(ref.slice(1)) - 1]
  if (task?.taskRef !== ref || task.status === 'Done' || typeof task.title !== 'string' || !task.title.trim())
    return noChanges

  const normalize = (title) => typeof title === 'string' && title.trim().normalize('NFC').toLowerCase()
  if (tasks.filter((item) => normalize(item?.title) === normalize(task.title)).length !== 1) return noChanges

  const fields = { type: { const: change.type }, taskRef: { const: ref } }
  if (change.type === 'reschedule') {
    const { date, time } = change
    if (
      typeof date !== 'string' ||
      !requestedDate.test(date) ||
      date.startsWith('0000') ||
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      typeof time !== 'string' ||
      !requestedTime.test(time)
    )
      return noChanges
    fields.date = { const: date }
    fields.time = { const: time }
  } else if (change.type !== 'complete') return noChanges
  if (Object.keys(change).length !== Object.keys(fields).length) return noChanges
  // The model may ask for clarification instead. The browser independently
  // checks the returned change and requires review before applying it.
  return object({ content: string, actions: { type: 'array', maxItems: 1, items: object(fields) } })
}

function installedModels(list) {
  if (!Array.isArray(list?.models)) throw failed()
  const local = new Map()
  const duplicates = new Set()
  for (const row of list.models) {
    const name = row?.name
    if (
      typeof name !== 'string' ||
      !modelName.test(name) ||
      name.includes('..') ||
      cloud.test(name) ||
      (row.model && row.model !== name) ||
      remote(row) ||
      !format(row) ||
      !Number.isSafeInteger(row.size) ||
      row.size < 1_000_000 ||
      !/^(?:sha256:)?[0-9a-f]{64}$/i.test(row.digest)
    )
      continue
    if (local.has(name)) duplicates.add(name)
    local.set(name, row.digest)
  }
  for (const name of duplicates) local.delete(name)
  return local
}

function canChat(show) {
  return (
    !remote(show) &&
    format(show) &&
    Array.isArray(show.capabilities) &&
    show.capabilities.includes('completion') &&
    typeof show.model_info === 'object' &&
    show.model_info !== null &&
    Object.keys(show.model_info).length > 0
  )
}

// Plain node:http with an explicit numeric address and no agent. No proxy
// lookup, redirects, client-supplied paths, model download or management APIs.
function send(transport, path, payload, signal) {
  return new Promise((resolve, reject) => {
    const body = payload && Buffer.from(JSON.stringify(payload))
    const req = transport(
      {
        hostname: '127.0.0.1',
        port: 11434,
        family: 4,
        agent: false,
        path,
        signal,
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {},
      },
      async (response) => {
        try {
          if (response.statusCode !== 200) {
            response.destroy()
            throw response.statusCode === 404 ? invalid() : failed()
          }
          const chunks = []
          let bytes = 0
          for await (const chunk of response) {
            bytes += chunk.length
            if (bytes > 2_000_000) throw failed()
            chunks.push(chunk)
          }
          resolve(JSON.parse(Buffer.concat(chunks)))
        } catch (error) {
          reject(error instanceof Fault ? error : failed())
        }
      },
    )
    req.on('error', () => reject(signal.aborted ? signal.reason : new Fault('ollama_offline', 503)))
    req.end(body)
  })
}

export function createOllama(transport = request) {
  const sessions = new Map()
  const tags = async (signal) => installedModels(await send(transport, '/api/tags', undefined, signal))
  const inspect = async (model, signal) => canChat(await send(transport, '/api/show', { model }, signal))

  function disconnect(ticket) {
    const current = sessions.get(ticket)
    if (current) {
      clearTimeout(current.timer)
      current.controller?.abort(disconnected())
      sessions.delete(ticket)
    }
    return {}
  }
  async function connect(external, previousTicket) {
    const signal = AbortSignal.any([external, AbortSignal.timeout(15_000)])
    const installed = await tags(signal)
    const names = [...installed.keys()]
    // Limit parallel reads for people with a large local model library.
    for (let start = 0; start < names.length; start += 4) {
      await Promise.all(
        names.slice(start, start + 4).map(async (name) => {
          try {
            if (await inspect(name, signal)) return
          } catch (error) {
            if (error.code !== 'ollama_changed') throw error
          }
          installed.delete(name)
        }),
      )
    }
    signal.throwIfAborted()
    if (!installed.size) throw new Fault('ollama_empty', 404)
    if (previousTicket) disconnect(previousTicket)
    if (sessions.size >= 24) disconnect(sessions.keys().next().value)
    const ticket = secret()
    const timer = setTimeout(() => disconnect(ticket), 12 * 60 * 60_000).unref()
    sessions.set(ticket, { installed, timer })
    return { ticket, models: [...installed.keys()].map((id) => ({ id, name: id })) }
  }

  async function ask({ ticket, model, messages }, external) {
    const current = sessions.get(ticket)
    if (!current) throw disconnected()
    if (!current.installed.has(model)) throw new Fault('invalid_model')
    if (current.controller) throw new Fault('rate_limit', 429)
    current.controller = new AbortController()
    const signal = AbortSignal.any([external, current.controller.signal, AbortSignal.timeout(120_000)])
    try {
      const latest = await tags(signal)
      if (latest.get(model) !== current.installed.get(model) || !(await inspect(model, signal)))
        throw invalid()
      signal.throwIfAborted()
      // The prompt is absent from both metadata requests above.
      const reply = await send(
        transport,
        '/api/chat',
        {
          model,
          messages,
          stream: false,
          format: responseFormat(messages),
          options: { num_predict: 2048, temperature: 0 },
        },
        signal,
      )
      signal.throwIfAborted()
      const text = reply?.message?.content
      if (remote(reply) || (reply?.model && reply.model !== model)) throw invalid()
      if (
        reply?.done !== true ||
        reply?.error ||
        reply?.message?.tool_calls?.length ||
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > 128_000
      )
        throw failed()
      return { text: text.trim() }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (['ollama_changed', 'ollama_offline'].includes(error.code)) disconnect(ticket)
      throw error
    } finally {
      current.controller = undefined
    }
  }
  function close() {
    for (const key of sessions.keys()) disconnect(key)
  }
  return { connect, disconnect, ask, close, active: (ticket) => sessions.has(ticket) }
}
