import { isMacApp } from '../desktop.ts'
/** Personal, interactive, text-only connections. No fallback between providers. */
export type ProviderId = 'chatgpt' | 'openrouter' | 'ollama'
export type ChatMessage = { role: 'user' | 'assistant' | 'system'; content: string }
export type ChatgptAccount = {
  id: string
  label: string
  active: boolean
  signedIn: boolean
}
export type ProviderStatus = {
  chatgpt: 'offline' | 'signed-out' | 'ready' | 'unsupported'
  openrouter: 'signed-out' | 'ready'
  ollama: 'offline' | 'signed-out' | 'ready'
  chatgptAccounts: ChatgptAccount[]
  hasChatgptRegistration: boolean
}
export const DEFAULT_OPENROUTER_MODEL = 'openrouter/free'

const explanations = {
  offline: 'Open Headquarters on your computer with the local companion running.',
  unsupported: 'This companion cannot use ChatGPT. Check your local setup and restart it.',
  unavailable: 'The provider is temporarily unavailable. Please try again later.',
  invalid_response: 'The provider returned an incomplete reply. Please try again.',
  invalid_model: 'Choose an available model before trying again.',
  invalid_input: 'Try a shorter message or start a new chat.',
  usage_limit: 'ChatGPT usage limit reached. Check this app’s limit and your plan in Manage usage.',
  rate_limit: 'Too many requests. Wait a moment, then try again.',
  plan_disabled:
    'ChatGPT plan use is off. Continue with ChatGPT and allow plan usage, or choose another provider.',
  ineligible: 'This ChatGPT account or workspace is not eligible for plan usage here.',
  forbidden: 'Provider access is restricted for this account, workspace or region.',
  signed_out: 'Sign in again to continue.',
  account_changed: 'The active ChatGPT account changed. Check your selected account before sending.',
  login_cancelled: 'Sign-in was cancelled. No new connection was made.',
  login_failed: 'Could not verify sign-in. Try connecting again.',
  invalid_client: 'This ChatGPT registration is unavailable. Forget it and connect again.',
  no_revocation:
    'Signed out locally. Remote sign-out was not confirmed. Disconnect Headquarters in ChatGPT settings.',
  storage: 'Sign-in needs temporary browser storage and a secure page. Use HTTPS or the local companion.',
  router_credits:
    'OpenRouter has insufficient credits for that request. Try a free model or a shorter message.',
  router_unavailable:
    'No eligible OpenRouter route is available for that model. Check your model and privacy settings.',
  router_failed: 'OpenRouter could not complete the request. Check the model and try again.',
  ollama_offline:
    'Open Ollama on this computer, then connect again. Headquarters uses 127.0.0.1 on port 11434.',
  ollama_empty:
    'No compatible local chat models were found. Install a local model in Ollama, then connect again.',
  ollama_changed: 'The installed model changed. Connect Ollama again to review the available local models.',
  ollama_disconnected: 'Connect Ollama in this tab to use an installed model.',
  ollama_failed: 'Ollama could not finish this reply. Check available memory or try a smaller local model.',
  timeout: 'The request timed out. Please try again.',
} as const

export class ProviderError extends Error {
  readonly code: keyof typeof explanations
  constructor(code: keyof typeof explanations) {
    super(explanations[code])
    this.name = 'ProviderError'
    this.code = code
  }
}

const PENDING = 'headquarters.oauth.v1'
const OPENROUTER = 'https://openrouter.ai'
const CALLBACK = 'hq_callback'
const HANDSHAKE = 'headquarters-v1'
const LOGIN_LIFETIME = 10 * 60_000
const secureSecret = /^[A-Za-z0-9_-]{43}$/
type Login = { provider: ProviderId; state: string; secret: string; path: string; issued: number }

// OpenRouter's PKCE exchange yields a spend-capable key. Keep it in module
// memory only. It must never enter browser storage, logs or workspace exports.
let routerKey: string | undefined
let routerGeneration = 0
let routerAbort = new AbortController()
let completing: Promise<ProviderId | null> | undefined
let observedAccount: string | undefined
let ollamaSession: { ticket: string; models: Model[] } | undefined

function isLoopback() {
  return (
    typeof window !== 'undefined' &&
    window.location.protocol === 'http:' &&
    window.location.hostname === '127.0.0.1'
  )
}

// Safari before 17.4 has no AbortSignal.any. Remove listeners as soon as
// each request ends, especially during the external browser poll loop.
export function combinedSignals(signals: AbortSignal[]) {
  if (typeof AbortSignal.any === 'function') return { signal: AbortSignal.any(signals), release: () => {} }
  const controller = new AbortController()
  function abort() {
    controller.abort()
  }
  for (const source of signals) {
    if (source.aborted) {
      abort()
      break
    }
    source.addEventListener('abort', abort, { once: true })
  }
  return {
    signal: controller.signal,
    release: () => signals.forEach((source) => source.removeEventListener('abort', abort)),
  }
}

async function request(
  url: string,
  init: RequestInit,
  timeout: number,
  signal?: AbortSignal,
  session?: AbortSignal,
) {
  const timer = AbortSignal.timeout(timeout)
  const { signal: combined, release } = combinedSignals([
    timer,
    ...(signal ? [signal] : []),
    ...(session ? [session] : []),
  ])
  try {
    const response = await fetch(url, {
      ...init,
      signal: combined,
      credentials: isMacApp() && url.startsWith('/') ? 'same-origin' : 'omit',
      cache: 'no-store',
      // WebKit sends Origin: null for same-origin POSTs with no-referrer.
      // Loopback requests can send the origin only, never the path or query.
      referrerPolicy: url.startsWith('/') ? 'strict-origin' : 'no-referrer',
      redirect: 'error',
    })
    const json = await response.json().catch(() => null)
    combined.throwIfAborted()
    return { status: response.status, ok: response.ok, json }
  } catch {
    if (signal?.aborted || session?.aborted) throw new DOMException('Request cancelled', 'AbortError')
    if (timer.aborted) throw new ProviderError('timeout')
    throw new ProviderError(url.startsWith('/') ? 'offline' : 'unavailable')
  } finally {
    release()
  }
}

async function companion(route: string, body: object = {}, signal?: AbortSignal) {
  if (!isLoopback()) throw new ProviderError('offline')
  const result = await request(
    '/api/headquarters/' + route,
    {
      method: 'POST',
      mode: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Headquarters': HANDSHAKE },
      body: JSON.stringify(body),
    },
    route === 'status' ? 4000 : 130_000,
    signal,
  )
  if (result.json?.service !== HANDSHAKE) throw new ProviderError('offline')
  if (!result.ok) {
    const code = result.json?.error
    if (code === 'account_changed' || code === 'signed_out' || code === 'plan_disabled') {
      if ('accountId' in body && body.accountId === observedAccount) observedAccount = undefined
    }
    throw new ProviderError(Object.hasOwn(explanations, code) ? code : 'unavailable')
  }
  return result.json
}

export async function getProviderStatus(): Promise<ProviderStatus> {
  let chatgpt: ProviderStatus['chatgpt'] = 'offline'
  let accounts: ChatgptAccount[] = []
  let ollama: ProviderStatus['ollama'] = 'offline'
  if (isLoopback()) {
    try {
      const session = ollamaSession
      const result = await companion('status', { ollamaTicket: session?.ticket })
      if (typeof window !== 'undefined' && Array.isArray(result.sourceProviders))
        window.dispatchEvent(new CustomEvent('hq:source-providers', {detail:result.sourceProviders}))
      // This flag describes companion support only. No daemon probe until Connect.
      if (ollamaSession === session && !result.ollamaActive) ollamaSession = undefined
      if (result.ollama === true) ollama = ollamaSession ? 'ready' : 'signed-out'
      if (
        !['ready', 'signed-out', 'unsupported'].includes(result.status) ||
        !Array.isArray(result.accounts)
      ) {
        throw new ProviderError('unsupported')
      }
      chatgpt = result.status
      accounts = result.accounts
      observedAccount = accounts.find((a) => a.active)?.id
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'unsupported') chatgpt = 'unsupported'
    }
  }
  return {
    chatgpt,
    ollama,
    openrouter: routerKey ? 'ready' : 'signed-out',
    chatgptAccounts: accounts,
    hasChatgptRegistration: accounts.length > 0,
  }
}

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function randomSecret() {
  return base64url(crypto.getRandomValues(new Uint8Array(32)))
}

async function routerSignIn(path: string) {
  const secret = randomSecret()
  const state = randomSecret()
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))
  const url = new URL('/auth', OPENROUTER)
  url.search = new URLSearchParams({
    callback_url: new URL(path, window.location.origin).href,
    code_challenge: base64url(new Uint8Array(hash)),
    code_challenge_method: 'S256',
    state,
    key_label: 'Headquarters',
    expiration: '1-day',
  }).toString()
  return { url, secret, state }
}

/** Hosted providers use full-page OAuth. Ollama discovery is explicit and tab-scoped. */
export async function connectProvider(provider: ProviderId, accountId?: string, signal?: AbortSignal) {
  if (provider === 'ollama') {
    const result = await companion('ollama/connect', { previousTicket: ollamaSession?.ticket })
    if (!secureSecret.test(result.ticket) || !Array.isArray(result.models) || !result.models.length) {
      throw new ProviderError('ollama_empty')
    }
    ollamaSession = { ticket: result.ticket, models: result.models }
    return
  }
  const loc = window.location
  if (
    !window.isSecureContext ||
    !crypto.subtle ||
    (loc.protocol !== 'https:' && !isLoopback() && loc.hostname !== 'localhost')
  ) {
    throw new ProviderError('storage')
  }
  // Exclude search and hash from the URL shared with the provider.
  const path = loc.pathname.startsWith('//') ? '/' : loc.pathname
  const signIn =
    provider === 'openrouter'
      ? await routerSignIn(path)
      : companionSignIn(await companion('connect', { accountId }, signal))
  await beginLogin(provider, signIn, path + loc.search + loc.hash, signal)
}

function companionSignIn(data: { state: string; binding: string }) {
  // The companion sends OpenAI login hints only as a direct redirect to OpenAI.
  const url = new URL('/auth/start', window.location.origin)
  url.searchParams.set('state', data.state)
  return { url, secret: data.binding, state: data.state }
}

async function beginLogin(
  provider: ProviderId,
  signIn: { state: string; secret: string; url: URL },
  path: string,
  signal?: AbortSignal,
) {
  if (!secureSecret.test(signIn.state) || !secureSecret.test(signIn.secret))
    throw new ProviderError('login_failed')
  const pending: Login = {
    provider,
    issued: Date.now(),
    path,
    state: signIn.state,
    secret: signIn.secret,
  }
  try {
    window.sessionStorage.setItem(PENDING, JSON.stringify(pending))
    if (!isMacApp()) {
      window.location.assign(signIn.url.href)
      return
    }
  } catch {
    throw new ProviderError('storage')
  }
  // OAuth runs in the system browser. The Mac window retains the original
  // sessionStorage even while a provider is open, including the PKCE verifier.
  let id: string | undefined
  const deadline = AbortSignal.timeout(LOGIN_LIFETIME)
  const { signal: cancelled, release } = combinedSignals(signal ? [signal, deadline] : [deadline])
  try {
    cancelled.throwIfAborted()
    const start = await companion(
      'desktop/start',
      { provider, state: signIn.state, challenge: signIn.url.searchParams.get('code_challenge') },
      cancelled,
    )
    if (typeof start.id !== 'string' || !secureSecret.test(start.id)) throw new ProviderError('login_failed')
    id = start.id
    window.location.assign('/desktop/open/' + id)
    while (!cancelled.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 650))
      cancelled.throwIfAborted()
      const response = await companion('desktop/poll', { id }, cancelled)
      if (response.pending) continue
      if (!response.result) throw new ProviderError('login_failed')
      cancelled.throwIfAborted()
      window.location.replace('/?' + new URLSearchParams(response.result))
      return
    }
    throw new ProviderError('timeout')
  } catch (error) {
    if (id) void companion('desktop/cancel', { id }).catch(() => {})
    try {
      window.sessionStorage.removeItem(PENDING)
    } catch {
      /* unavailable */
    }
    if (signal?.aborted) throw new ProviderError('login_cancelled')
    if (deadline.aborted) throw new ProviderError('timeout')
    throw error
  } finally {
    release()
  }
}

function consumeLogin() {
  try {
    const value = window.sessionStorage.getItem(PENDING)
    window.sessionStorage.removeItem(PENDING)
    return value ? (JSON.parse(value) as Login) : undefined
  } catch {
    throw new ProviderError('storage')
  }
}

async function completeLogin(
  query: URLSearchParams,
  signal?: AbortSignal,
  onRetry?: () => void,
): Promise<ProviderId | null> {
  const generation = routerGeneration
  // Remove OAuth parameters synchronously before any exchange or external links.
  window.history.replaceState(window.history.state, '', window.location.pathname + window.location.hash)
  const login = consumeLogin()
  if (
    !login ||
    !secureSecret.test(login.secret) ||
    !secureSecret.test(login.state) ||
    !Number.isFinite(login.issued) ||
    typeof login.path !== 'string' ||
    login.issued > Date.now() ||
    Date.now() - login.issued >= LOGIN_LIFETIME ||
    !login.path.startsWith('/') ||
    new URL(login.path, window.location.origin).origin !== window.location.origin
  ) {
    throw new ProviderError('login_failed')
  }
  window.history.replaceState(window.history.state, '', login.path)
  if (login.provider === 'chatgpt') {
    if (query.getAll(CALLBACK).length !== 1 || query.get(CALLBACK) !== login.state)
      throw new ProviderError('login_failed')
    const result = await companion('finish', { state: login.state, binding: login.secret })
    if (result.retry) {
      onRetry?.()
      await beginLogin('chatgpt', companionSignIn(result.retry), login.path, signal)
      return null
    }
    observedAccount = result.accountId
    return 'chatgpt'
  }
  // OpenRouter omits state when a user declines authorization. Never exchange on error.
  if (query.has('error')) throw new ProviderError('login_cancelled')
  const code = query.get('code')
  if (
    login.provider !== 'openrouter' ||
    query.getAll('state').length !== 1 ||
    query.get('state') !== login.state ||
    query.getAll('code').length !== 1 ||
    !code ||
    code.length > 4096
  )
    throw new ProviderError('login_failed')
  const result = await request(
    OPENROUTER + '/api/v1/auth/keys',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, code_verifier: login.secret, code_challenge_method: 'S256' }),
    },
    20_000,
    routerAbort.signal,
  )
  const key = result.json?.key
  if (!result.ok || typeof key !== 'string' || !key || generation !== routerGeneration) {
    throw new ProviderError('login_failed')
  }
  routerKey = key
  return 'openrouter'
}

/** Invoke on initial app mount, before routing. Safe to call twice under StrictMode. */
export function finishProviderLogin(signal?: AbortSignal, onRetry?: () => void): Promise<ProviderId | null> {
  if (completing) return completing
  const query = new URLSearchParams(window.location.search)
  if (!query.has(CALLBACK) && !query.has('code') && !query.has('error')) {
    // Navigating back without a callback abandons the previous sign-in.
    try {
      window.sessionStorage.removeItem(PENDING)
    } catch {
      /* Optional outside sign-in. */
    }
    return Promise.resolve(null)
  }
  completing = completeLogin(query, signal, onRetry).finally(() => {
    completing = undefined
  })
  return completing
}

export async function disconnectProvider(provider: ProviderId, accountId?: string) {
  if (provider === 'ollama') {
    const ticket = ollamaSession?.ticket
    ollamaSession = undefined
    if (ticket) await companion('ollama/disconnect', { ticket })
    return
  }
  if (provider === 'openrouter') {
    routerGeneration++
    routerKey = undefined
    routerAbort.abort()
    routerAbort = new AbortController()
    return
  }
  await companion('disconnect', { accountId: accountId ?? observedAccount })
  if (!accountId || accountId === observedAccount) observedAccount = undefined
}

export async function forgetChatgptRegistration(accountId?: string) {
  await companion('forget', { accountId: accountId ?? observedAccount })
  if (!accountId || accountId === observedAccount) observedAccount = undefined
}

type Model = { id: string; name: string }
let catalog: { accountId?: string; task: Promise<Model[]> } | undefined

export async function getOllamaModels(): Promise<Model[]> {
  if (!ollamaSession) throw new ProviderError('ollama_disconnected')
  return ollamaSession.models.map(({ id, name }) => ({ id, name }))
}

async function askOllama(messages: ChatMessage[], signal?: AbortSignal, selected?: string): Promise<string> {
  const session = ollamaSession
  if (!session) throw new ProviderError('ollama_disconnected')
  const model = selected || session.models[0].id
  if (!session.models.some((item) => item.id === model)) throw new ProviderError('invalid_model')
  try {
    const { text } = await companion('ollama/ask', { messages, model, ticket: session.ticket }, signal)
    if (ollamaSession !== session) throw new ProviderError('ollama_disconnected')
    if (typeof text !== 'string' || !text.trim()) throw new ProviderError('invalid_response')
    return text.trim()
  } catch (error) {
    if (
      ollamaSession === session &&
      error instanceof ProviderError &&
      ['ollama_changed', 'ollama_disconnected', 'ollama_offline', 'offline'].includes(error.code)
    ) {
      ollamaSession = undefined
    }
    throw error
  }
}

/** Coalesce duplicate React mounts, without reusing a catalog across accounts. */
export function getChatgptModels(): Promise<Model[]> {
  if (catalog && catalog.accountId === observedAccount) return catalog.task
  const task = companion('models', { accountId: observedAccount })
    .then((result) => result.models as Model[])
    .finally(() => {
      if (catalog?.task === task) catalog = undefined
    })
  catalog = { accountId: observedAccount, task }
  return task
}

export function isValidRouterModel(input: string): boolean {
  const model = input.trim()
  return (
    model.length <= 160 &&
    /^~?[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*(?::(?:free|nitro|floor|exacto|thinking|extended))?$/i.test(
      model,
    )
  )
}

async function askRouter(messages: ChatMessage[], signal?: AbortSignal, model?: string): Promise<string> {
  const key = routerKey
  if (!key) throw new ProviderError('signed_out')
  const selected = model?.trim() || DEFAULT_OPENROUTER_MODEL
  if (!isValidRouterModel(selected)) throw new ProviderError('invalid_model')
  const result = await request(
    OPENROUTER + '/api/v1/chat/completions',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({
        model: selected,
        messages,
        stream: false,
        max_tokens: 2048,
        provider: { data_collection: 'deny' },
      }),
    },
    120_000,
    signal,
    routerAbort.signal,
  )
  if (routerKey !== key) throw new ProviderError('signed_out')
  // A provider may return a string error identifier (or no body at all).
  // Never let that override a 401 or allow another send with the rejected key.
  const code = result.json?.error?.code
  const status =
    typeof code === 'number' || (typeof code === 'string' && /^\d{3}$/.test(code))
      ? Number(code)
      : result.status
  if (result.status === 401 || status === 401) {
    await disconnectProvider('openrouter')
    throw new ProviderError('signed_out')
  }
  if (status === 402) throw new ProviderError('router_credits')
  if (status === 429) throw new ProviderError('rate_limit')
  if (status === 404 || status === 503) throw new ProviderError('router_unavailable')
  if (status === 403) throw new ProviderError('forbidden')
  if (!result.ok || result.json?.error) throw new ProviderError('router_failed')
  const answer = result.json?.choices?.[0]?.message?.content
  if (typeof answer !== 'string' || !answer.trim()) throw new ProviderError('invalid_response')
  return answer.trim()
}

/** The caller explicitly scopes the context and named provider for each turn. */
export async function askProvider(
  provider: ProviderId,
  messages: readonly ChatMessage[],
  signal?: AbortSignal,
  model?: string,
  expectedAccount?: string,
): Promise<string> {
  signal?.throwIfAborted()
  if (
    !messages.length ||
    messages.length > 128 ||
    messages.at(-1)?.role !== 'user' ||
    messages.some(
      (m) =>
        !['system', 'user', 'assistant'].includes(m.role) ||
        typeof m.content !== 'string' ||
        !m.content.trim(),
    ) ||
    messages.reduce((size, m) => size + m.content.length, 0) > 96_000
  )
    throw new ProviderError('invalid_input')
  const input = messages.map(({ role, content }) => ({ role, content }))
  if (provider === 'ollama') return askOllama(input, signal, model)
  if (provider === 'openrouter') return askRouter(input, signal, model)
  if (provider !== 'chatgpt') throw new ProviderError('unsupported')
  // A failed model lookup can invalidate the last account observed in this
  // tab. Never discover a replacement account while sending someone's prompt.
  if (expectedAccount && expectedAccount !== observedAccount) throw new ProviderError('account_changed')
  const accountId = observedAccount
  if (!accountId) throw new ProviderError(isLoopback() ? 'signed_out' : 'offline')
  const result = await companion('ask', { messages: input, model, accountId }, signal)
  if (observedAccount !== accountId) throw new ProviderError('account_changed')
  if (typeof result.text !== 'string' || !result.text.trim()) throw new ProviderError('invalid_response')
  return result.text.trim()
}
