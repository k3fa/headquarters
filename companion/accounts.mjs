import { randomUUID, timingSafeEqual } from 'node:crypto'
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { allowed, createOpenAI, Fault, newAuthorization } from './openai.mjs'

const loginFailed = () => new Fault('login_failed')
const accountChanged = () => new Fault('account_changed', 409)
const storageFault = () => new Fault('unsupported', 503)
const renewable = (tokens) => Boolean(tokens?.refreshToken && tokens.scopes.includes('offline_access'))
const signedIn = (tokens) => Boolean(tokens && (renewable(tokens) || tokens.expires > Date.now()))

// No credentials, account details or network requests until a user connects.
// Only this app's private directory is read. The CLI and workspace are unrelated.
async function checkPrivate(path, directory) {
  const stat = await lstat(path)
  if (
    !(directory ? stat.isDirectory() : stat.isFile()) ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  )
    throw storageFault()
}
async function load(directory, file) {
  try {
    await checkPrivate(directory, true)
    await checkPrivate(file, false)
    const data = JSON.parse(await readFile(file, 'utf8'))
    if (
      data?.version !== 1 ||
      !/^urn:uuid:[0-9a-f-]{36}$/.test(data.hostId) ||
      !Array.isArray(data.accounts) ||
      data.accounts.some(
        (a) =>
          typeof a.id !== 'string' ||
          typeof a.clientId !== 'string' ||
          typeof a.subject !== 'string' ||
          typeof a.label !== 'string' ||
          (a.tokens &&
            (!Array.isArray(a.tokens.scopes) ||
              !Number.isFinite(a.tokens.expires) ||
              typeof a.tokens.accessToken !== 'string' ||
              (a.tokens.scopes.includes('offline_access') && !renewable(a.tokens)) ||
              (a.tokens.refreshToken !== undefined && typeof a.tokens.refreshToken !== 'string') ||
              typeof a.tokens.idToken !== 'string')),
      )
    )
      throw storageFault()
    return data
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw storageFault()
  }
}

async function save(directory, file, data) {
  const temp = join(directory, '.session-' + randomUUID())
  try {
    await mkdir(directory, { mode: 0o700, recursive: true })
    await checkPrivate(directory, true)
    const writer = await open(temp, 'wx', 0o600)
    try {
      await writer.writeFile(JSON.stringify(data))
      await writer.sync()
    } finally {
      await writer.close()
    }
    await rename(temp, file)
  } catch {
    await unlink(temp).catch(() => {})
    throw storageFault()
  }
}

function sameSecret(a, b) {
  return (
    typeof a === 'string' && /^[A-Za-z0-9_-]{43}$/.test(a) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
  )
}

export async function createAccounts(directory, api = createOpenAI()) {
  const file = join(directory, 'session.json')
  let data = await load(directory, file)
  const pending = new Map()
  const inflight = new Map()
  let tail = Promise.resolve()

  // One process owns the fixed loopback port. Within it, serialize mutations,
  // including token rotation, so two tabs cannot spend one refresh token twice.
  function serialize(work) {
    const job = tail.then(work)
    tail = job.catch(() => {})
    return job
  }

  async function commit(next) {
    await save(directory, file, next)
    data = next
  }

  const find = (id) => data?.accounts.find((a) => a.id === id)
  function status() {
    const active = find(data?.active)?.tokens
    return {
      status: signedIn(active) && allowed(active) ? 'ready' : 'signed-out',
      accounts: (data?.accounts ?? []).map(({ id, label, tokens }) => ({
        id,
        label,
        active: id === data.active,
        signedIn: signedIn(tokens),
      })),
    }
  }

  function removePending(state) {
    clearTimeout(pending.get(state)?.timer)
    pending.delete(state)
  }
  function checkedAttempt(state) {
    const attempt = pending.get(state)
    if (!attempt || attempt.expires <= Date.now()) throw loginFailed()
    return attempt
  }

  function remember(attempt) {
    if (pending.size >= 8) removePending(pending.keys().next().value)
    attempt.timer = setTimeout(() => removePending(attempt.state), 600_000).unref()
    pending.set(attempt.state, attempt)
    return { state: attempt.state, binding: attempt.binding }
  }

  function connect(origin, accountId) {
    return serialize(async () => {
      if (!data) await commit({ version: 1, hostId: 'urn:uuid:' + randomUUID(), accounts: [] })
      const id = accountId ?? data.active ?? data.accounts[0]?.id
      const account = find(id)
      if (id && id !== 'new' && !account) throw accountChanged()
      return remember(newAuthorization(origin, data.hostId, account))
    })
  }

  function authorize(state) {
    const attempt = checkedAttempt(state)
    if (!attempt.url) throw loginFailed()
    const url = attempt.url
    delete attempt.url
    return url
  }

  function callback(query) {
    const state = query.get('state')
    if (query.getAll('state').length !== 1) throw loginFailed()
    const attempt = checkedAttempt(state)
    if (attempt.url || attempt.callback) throw loginFailed()
    for (const field of ['code', 'client_id', 'error']) {
      if (query.getAll(field).length > 1) throw loginFailed()
    }
    // No exchange on this public GET. The original tab proves possession of
    // the separate, single-use binding before a provider session can change.
    attempt.callback = {
      code: query.get('code'),
      clientId: query.get('client_id') ?? undefined,
      error: query.get('error'),
    }
    return state
  }

  function finish(state, binding) {
    return serialize(async () => {
      const attempt = checkedAttempt(state)
      if (!attempt.callback || !sameSecret(binding, attempt.binding)) throw loginFailed()
      removePending(state)
      const existing = find(attempt.accountId)
      if (attempt.accountId && !existing) throw accountChanged()
      let result
      try {
        result = await api.exchange(attempt, existing)
      } catch (error) {
        // A spent or expired authorization code gets one fresh PKCE transaction.
        // Reuse the issued registration. No new identity is saved until verified.
        const clientId = error.diagnostics?.retryClientId
        if (!clientId || attempt.retryClientId) throw error
        const origin = new URL(attempt.redirect).origin
        const retry = newAuthorization(origin, data.hostId, existing ?? { clientId })
        retry.retryClientId = clientId
        return { retry: remember(retry) }
      }
      if (!existing && data.accounts.some((a) => a.clientId === result.clientId)) throw loginFailed()
      const id = existing?.id ?? randomUUID()
      const label = existing?.label ?? (result.email ?? 'ChatGPT') + ' · ' + id.slice(0, 6)
      const account = { id, label, clientId: result.clientId, subject: result.subject, tokens: result.tokens }
      const accounts = existing
        ? data.accounts.map((a) => (a.id === id ? account : a))
        : [...data.accounts, account]
      inflight.get(data.active)?.abort(accountChanged())
      await commit({ ...data, active: id, accounts })
      if (!allowed(account.tokens)) throw new Fault('plan_disabled', 403)
      return { accountId: id }
    })
  }

  function disconnect(accountId, forget = false) {
    return serialize(async () => {
      const id = accountId ?? data?.active
      const account = find(id)
      if (!account) throw accountChanged()
      inflight.get(id)?.abort(new Fault('signed_out', 401))
      for (const [state, attempt] of pending) {
        if (attempt.accountId === id) removePending(state)
      }
      const revoked = !account.tokens?.refreshToken || (await api.revoke(account))
      const accounts = forget
        ? data.accounts.filter((a) => a.id !== id)
        : data.accounts.map((a) => (a.id === id ? { ...a, tokens: undefined } : a))
      // Forgetting an active account must never switch billing to a different one.
      const active = forget && data.active === id ? undefined : data.active
      await commit({ ...data, active, accounts })
      if (!revoked) throw new Fault('no_revocation', 502)
      return {}
    })
  }

  async function withSession(id, externalSignal, action) {
    const controller = new AbortController()
    if (inflight.has(id)) throw new Fault('rate_limit', 429)
    inflight.set(id, controller)
    const signal = AbortSignal.any([externalSignal, controller.signal, AbortSignal.timeout(120_000)])
    const replace = (tokens) =>
      commit({
        ...data,
        accounts: data.accounts.map((a) => (a.id === id ? { ...a, tokens } : a)),
      })
    let renewed = false
    const authorizeSession = () =>
      serialize(async () => {
        signal.throwIfAborted()
        if (!id || id !== data?.active) throw accountChanged()
        const account = find(id)
        if (!signedIn(account?.tokens)) throw new Fault('signed_out', 401)
        if (!allowed(account.tokens)) throw new Fault('plan_disabled', 403)
        if (!renewable(account.tokens) || account.tokens.expires > Date.now() + 45_000) return account.tokens
        let fresh
        try {
          fresh = await api.refresh(account)
        } catch (error) {
          if (error.diagnostics?.terminal) await replace(undefined)
          throw error
        }
        await replace(fresh)
        renewed = true
        if (!allowed(fresh)) throw new Fault('plan_disabled', 403)
        return fresh
      })

    try {
      // Retry only a rejected or expired catalog read, and rotate at most
      // once per request. Once the prompt has been handed off, never replay it.
      for (let attempt = 0; ; attempt++) {
        const tokens = await authorizeSession()
        signal.throwIfAborted()
        let started = false
        try {
          const models = await api.models(tokens, signal)
          signal.throwIfAborted()
          if (tokens.expires <= Date.now()) throw new Fault('signed_out', 401)
          started = true
          const result = await action(models, tokens, signal)
          signal.throwIfAborted()
          return result
        } catch (error) {
          if (error.code !== 'signed_out' || signal.aborted) throw error
          // A rejected access token does not prove the refresh grant was
          // revoked. Expire just this credential, never a newer login.
          await serialize(async () => {
            signal.throwIfAborted()
            if (id !== data?.active || find(id)?.tokens !== tokens) throw accountChanged()
            await replace(renewable(tokens) ? { ...tokens, expires: 0 } : undefined)
          })
          if (started || attempt > 0 || renewed || !renewable(tokens)) throw error
        }
      }
    } catch (error) {
      if (signal.aborted) throw signal.reason
      throw error
    } finally {
      inflight.delete(id)
    }
  }

  const models = (accountId, signal) => withSession(accountId, signal, (choices) => ({ models: choices }))
  const ask = (body, signal) =>
    withSession(body.accountId, signal, async (choices, tokens, abort) => {
      const model = body.model ?? choices[0].id
      if (!choices.some((m) => m.id === model)) throw new Fault('invalid_model')
      return { text: await api.ask(tokens, model, body.messages, abort) }
    })
  function close() {
    for (const id of pending.keys()) removePending(id)
    for (const operation of inflight.values()) operation.abort()
  }
  return { status, connect, authorize, callback, finish, disconnect, models, ask, close }
}
