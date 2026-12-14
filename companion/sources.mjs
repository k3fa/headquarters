// Calendar, mail and Drive authorization are completely separate from AI.
// The browser-facing API can select a service, never an endpoint or token.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Fault, secret } from './openai.mjs'
import { authorization, obtainTokens, sourceExpiry } from './sourcesOAuth.mjs'
import { readSourceConfig, seal, sourceStore, unseal } from './sourcesStorage.mjs'

const invalid = () => new Fault('invalid_input', 400)
const cancelled = () => new Fault('cancelled', 409)
const unsupported = () => new Fault('unsupported', 503)
const lifetime = 10 * 60_000
const kinds = ['mail', 'calendar', 'drive']
const sameServices = (a, b) => a.length === b.length && a.every((kind) => b.includes(kind))

// A claimed poll can race a local IndexedDB failure or app shutdown. Until
// the first page of a new account is requested, persist only a random ID
// and a salted identity binding. A crashed client can retry that same ID
// after proving the same provider account and exact service set again.
function binding(id, provider, subject, services) {
  return createHash('sha256')
    .update(JSON.stringify([id, provider, subject, [...services].sort()]))
    .digest('hex')
}
function durable(row) {
  if (!row.stagedUntil) return row
  return { id: row.id, binding: binding(row.id, row.provider, row.subject, row.services) }
}

export const sourceFields = {
  'sources/status': [],
  'sources/start': ['provider', 'services', 'accountId'],
  'sources/poll': ['id'],
  'sources/cancel': ['id'],
  'sources/page': ['accountId', 'kind', 'cursor'],
  'sources/disconnect': ['accountId'],
}

async function readPage(input) {
  const { readSourcePage } = await import('./sourceReaders.mjs')
  return readSourcePage(input)
}

function checkedId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f-]{36}$/.test(value)) throw invalid()
  return value
}

function checkedServices(value) {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > kinds.length ||
    new Set(value).size !== value.length ||
    !value.every((kind) => kinds.includes(kind))
  )
    throw invalid()
  return value
}

// Continuations contain account metadata and provider paging tokens. Persist
// only authenticated ciphertext, bound to the exact account and collection.
function cursorCodec({ id, cursorKey }, kind) {
  const key = Buffer.from(cursorKey, 'base64url')
  const purpose = 'hq-cursor-v1:' + id + ':' + kind
  return {
    read(value) {
      if (value === '') return ''
      if (typeof value !== 'string' || value.length > 192 * 1024) throw invalid()
      try {
        return unseal(key, purpose, value)
      } catch {
        throw invalid()
      }
    },
    write(value) {
      if (value === '') return ''
      if (typeof value !== 'string' || Buffer.byteLength(value) > 128 * 1024) throw invalid()
      return seal(key, purpose, value)
    },
  }
}

export async function createSources(
  directory,
  { openBrowser, fetchImpl = fetch, reader = readPage, keyProvider },
) {
  const config = await readSourceConfig(directory)
  const providers = Object.keys(config)
  const store = sourceStore(directory, keyProvider)
  const inflight = new Map()
  let accounts, loading, pending, stagedTimer
  let tail = Promise.resolve()
  const find = (id) => accounts.find((a) => a.id === id)
  const active = (a) =>
    !!a?.refresh &&
    config[a.provider]?.clientId === a.clientId &&
    (!a.stagedUntil || a.stagedUntil > Date.now())
  const describe = (a) => ({
    id: a.id,
    provider: a.provider,
    label: a.label,
    services: a.services,
    expired: !active(a),
  })

  // Avoid opening the keychain on an ordinary provider status request.
  async function load() {
    if (!accounts) {
      loading ??= store
        .load()
        .then((data) => {
          accounts = data
        })
        .finally(() => {
          loading = undefined
        })
      await loading
    }
  }

  function serialize(operation) {
    const job = tail.then(operation)
    tail = job.catch(() => {})
    return job
  }

  function scheduleExpiry() {
    clearTimeout(stagedTimer)
    const soonest = accounts.reduce((ms, row) => Math.min(ms, row.stagedUntil ?? Infinity), Infinity)
    if (Number.isFinite(soonest))
      stagedTimer = setTimeout(dropAbandoned, Math.max(1, soonest - Date.now())).unref()
  }

  function dropAbandoned() {
    void serialize(async () => {
      accounts = accounts.map((row) => (row.stagedUntil <= Date.now() ? durable(row) : row))
      scheduleExpiry()
    })
  }

  async function save(next, signal) {
    signal?.throwIfAborted()
    // Bound stale, non-identifying retry markers. A disconnect removes
    // the marker even if interrupted setup was never resumed.
    const abandoned = next.filter((row) => row.binding).slice(0, -32)
    if (abandoned.length) next = next.filter((row) => !abandoned.includes(row))
    await store.save(next.map(durable), signal)
    accounts = next
    scheduleExpiry()
  }

  function put(row, signal) {
    const next = find(row.id) ? accounts.map((a) => (a.id === row.id ? row : a)) : [...accounts, row]
    return save(next, signal)
  }

  function cancel(attempt) {
    if (!attempt || pending !== attempt) return
    clearTimeout(attempt.timer)
    pending = undefined
    attempt.controller.abort(cancelled())
  }

  function abortReads(id) {
    for (const controller of inflight.get(id) ?? []) controller.abort(sourceExpiry())
  }

  async function start(origin, { provider, services, accountId }, signal) {
    if (typeof provider !== 'string' || !providers.includes(provider)) throw unsupported()
    checkedServices(services)
    if (accountId !== undefined) {
      const existing = find(checkedId(accountId))
      if (
        !existing ||
        (!existing.binding && (existing.provider !== provider || !sameServices(existing.services, services)))
      )
        throw invalid()
    }
    cancel(pending)
    const attempt = {
      ...authorization(origin, provider, config[provider], services),
      provider,
      services,
      accountId,
      id: secret(),
      expires: Date.now() + lifetime,
      controller: new AbortController(),
    }
    pending = attempt
    attempt.timer = setTimeout(() => cancel(attempt), lifetime).unref()
    try {
      signal.throwIfAborted()
      // Only an explicit same-origin start request can launch a browser.
      await openBrowser(attempt.url)
      signal.throwIfAborted()
      attempt.controller.signal.throwIfAborted()
      return { id: attempt.id }
    } catch {
      cancel(attempt)
      throw new Fault('unavailable', 502)
    }
  }

  function callback(provider, query) {
    const attempt = pending
    if (
      !attempt ||
      attempt.expires <= Date.now() ||
      attempt.provider !== provider ||
      attempt.returned ||
      query.getAll('state').length !== 1 ||
      query.get('state') !== attempt.state
    )
      return
    if (query.getAll('error').length + query.getAll('code').length !== 1) return
    // This GET arrives in an unrelated browser. It never writes a connection,
    // exposes credentials or triggers the exchange. A separate app-only
    // secret and, for WKWebView, its session cookie, are required to claim it.
    const code = query.get('code')
    if (query.has('error')) attempt.error = query.get('error') === 'access_denied' ? 'denied' : 'login_failed'
    else if (code && code.length <= 8192 && !/[\x00-\x20\x7f]/.test(code)) attempt.code = code
    else return
    attempt.returned = true
  }

  async function poll(attempt, externalSignal) {
    if (!attempt.returned || attempt.claimed) return { pending: true }
    attempt.claimed = true
    const signal = AbortSignal.any([externalSignal, attempt.controller.signal, AbortSignal.timeout(45_000)])
    const { provider, services, accountId } = attempt
    const client = config[provider]
    try {
      if (attempt.error) throw new Fault(attempt.error, attempt.error === 'denied' ? 403 : 400)
      const target = accountId ? find(accountId) : undefined
      if (accountId && !target) throw sourceExpiry()
      const grant = await obtainTokens({
        provider,
        services,
        client,
        attempt,
        account: target?.binding ? undefined : target,
        fetchImpl,
        signal,
      })
      return await serialize(async () => {
        signal.throwIfAborted()
        if (target?.binding && target.binding !== binding(accountId, provider, grant.subject, services))
          throw new Fault('wrong_account', 409)
        const existing = accounts.find((a) => a.provider === provider && a.subject === grant.subject)
        if (accountId && existing?.id !== accountId && (!target?.binding || existing))
          throw new Fault('wrong_account', 409)
        if (existing && !sameServices(existing.services, services)) throw new Fault('already_connected', 409)
        const row = {
          id: existing?.id ?? accountId ?? randomUUID(),
          ...(!existing || existing.stagedUntil ? { stagedUntil: Date.now() + lifetime } : {}),
          provider,
          services,
          clientId: client.clientId,
          cursorKey: existing?.cursorKey ?? randomBytes(32).toString('base64url'),
          ...grant,
        }
        abortReads(row.id)
        await put(row, signal)
        return { account: describe(row) }
      })
    } finally {
      cancel(attempt)
    }
  }

  async function expire(account) {
    const { access, refresh, expires, ...removed } = account
    await put(removed)
  }

  async function credential(accountId, rejected, signal) {
    return serialize(async () => {
      signal.throwIfAborted()
      let row = find(accountId)
      if (!row || !active(row)) throw sourceExpiry()
      if (row.stagedUntil) {
        const { stagedUntil, ...claimed } = row
        await put(claimed, signal)
        row = claimed
      }
      if (row.access && row.access !== rejected && row.expires > Date.now() + 45_000) return row.access
      const { provider, services } = row
      try {
        const grant = await obtainTokens({
          provider,
          services,
          account: row,
          client: config[provider],
          fetchImpl,
          signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
        })
        await put({ ...row, ...grant }, signal)
        return grant.access
      } catch (error) {
        signal.throwIfAborted()
        if (['expired', 'denied', 'wrong_account', 'login_failed'].includes(error.code)) {
          await expire(row)
          throw sourceExpiry()
        }
        throw error
      }
    })
  }

  async function page({ accountId, kind, cursor }, externalSignal) {
    const row = find(checkedId(accountId))
    if (!row || !active(row)) throw sourceExpiry()
    if (!row.services.includes(kind)) throw new Fault('denied', 403)
    const codec = cursorCodec(row, kind)
    const position = codec.read(cursor)
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, externalSignal, AbortSignal.timeout(120_000)])
    if (!inflight.has(accountId)) inflight.set(accountId, new Set())
    const jobs = inflight.get(accountId)
    jobs.add(controller)
    try {
      let rejected
      for (;;) {
        const token = await credential(accountId, rejected, signal)
        signal.throwIfAborted()
        try {
          const result = await reader({
            provider: row.provider,
            service: kind,
            token,
            cursor: position,
            signal,
            fetchImpl,
          })
          signal.throwIfAborted()
          if (!active(find(accountId))) throw sourceExpiry()
          if (result.next && result.next === position) throw invalid()
          return { items: result.items, next: codec.write(result.next) }
        } catch (error) {
          signal.throwIfAborted()
          // Only replay the same read-only page, and at most once. An old
          // response must never expire a newer login or another account.
          if (error.code !== 'expired') throw error
          if (rejected) {
            await serialize(async () => {
              signal.throwIfAborted()
              const current = find(accountId)
              if (current?.access === token) await expire(current)
            })
            throw sourceExpiry()
          }
          rejected = token
        }
      }
    } finally {
      jobs.delete(controller)
      if (!jobs.size) inflight.delete(accountId)
    }
  }

  async function disconnect(id) {
    checkedId(id)
    // Stop unclaimed sign-ins as well, since a new-account grant may resolve
    // to the very same identity as the row being removed.
    cancel(pending)
    abortReads(id)
    return serialize(async () => {
      abortReads(id)
      const next = accounts.filter((a) => a.id !== id)
      if (next.length !== accounts.length) await save(next)
      return {}
    })
  }

  async function api(route, body, origin, signal) {
    await load()
    signal.throwIfAborted()
    switch (route) {
      case 'sources/status':
        return {
          providers,
          accounts: accounts.filter((row) => !row.binding && (!row.stagedUntil || active(row))).map(describe),
        }
      case 'sources/start':
        return start(origin, body, signal)
      case 'sources/page':
        return page(body, signal)
      case 'sources/disconnect':
        return disconnect(body.accountId)
      case 'sources/poll':
      case 'sources/cancel': {
        const attempt = pending
        if (!attempt || attempt.id !== body.id || attempt.expires <= Date.now()) throw sourceExpiry()
        if (route === 'sources/poll') return poll(attempt, signal)
        cancel(attempt)
        return {}
      }
      default:
        throw invalid()
    }
  }

  function close() {
    cancel(pending)
    clearTimeout(stagedTimer)
    for (const id of inflight.keys()) abortReads(id)
  }

  return { providers, callback, api, close }
}
