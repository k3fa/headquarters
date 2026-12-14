/**
 * OpenAI's documented Sign in with ChatGPT public-client flow.
 * https://developers.openai.com/siwc/token-sharing-open-source
 * The provider endpoints are constants. No client-supplied URLs, API keys or tools.
 */
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const ISSUER = 'https://auth.openai.com'
const API = 'https://api.openai.com/v1'
const TOKEN = ISSUER + '/api/accounts/oauth/token'
const DYNAMIC = 'dynamic_agent_client'
const PLAN = 'chatgpt.tokens.use.direct'
const SCOPE = 'openid profile email offline_access resource.invoke ' + PLAN
const BAD_GRANT = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
])

export class Fault extends Error {
  constructor(code, status = 400, diagnostics = {}) {
    super(code)
    this.code = code
    this.status = status
    this.diagnostics = diagnostics
  }
}
export const secret = () => randomBytes(32).toString('base64url')
export const allowed = (tokens) =>
  Boolean(tokens?.scopes.includes(PLAN) && tokens.scopes.includes('resource.invoke'))
const failure = () => new Fault('login_failed')
const expired = () => new Fault('signed_out', 401, { terminal: true })
const malformed = () => new Fault('invalid_response', 502)
const bounded = (s, max = 8192) =>
  typeof s === 'string' && s.length > 0 && s.length <= max && !/[\x00-\x1f\x7f]/.test(s)
const validClient = (id) => typeof id === 'string' && /^[A-Za-z0-9_.-]{1,256}$/.test(id) && id !== DYNAMIC

export function newAuthorization(origin, hostId, account) {
  const state = secret()
  const nonce = secret()
  const verifier = secret()
  const redirect = origin + '/auth/callback'
  const url = new URL('/api/accounts/authorize', ISSUER)
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: account?.clientId ?? DYNAMIC,
    ext_agent_host_id: hostId,
    redirect_uri: redirect,
    scope: SCOPE,
    resource: API,
    state,
    nonce,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString()
  if (!account) url.searchParams.set('agent_name_hint', 'Headquarters')
  if (account?.tokens?.idToken) url.searchParams.set('id_token_hint', account.tokens.idToken)
  if (account?.tokens && !allowed(account.tokens)) url.searchParams.set('prompt', 'consent')
  return {
    state,
    nonce,
    verifier,
    redirect,
    url: url.href,
    binding: secret(),
    expires: Date.now() + 10 * 60_000,
    accountId: account?.id,
  }
}

/** Keep upstream bodies, tokens, prompts and personal data out of logs and UI errors. */
function providerFault(response, body) {
  const status = response.status
  const error = body?.error ?? body
  const code = typeof error === 'string' ? error : error?.code
  const requestId = response.headers.get('x-request-id')
  const diagnostics = {
    httpStatus: status,
    requestId: bounded(requestId, 160) ? requestId : undefined,
    shape: body?.error ? 'error' : body?.detail ? 'detail' : 'other',
    providerCode: bounded(code, 128) ? code : undefined,
    param: bounded(error?.param, 96) ? error.param : undefined,
  }
  const fault = (name, http = status) => new Fault(name, http >= 400 && http <= 599 ? http : 502, diagnostics)
  if (code === 'subscription_sharing_user_not_eligible') return fault('ineligible', 403)
  if (code === 'subscription_sharing_usage_limit_exceeded') return fault('usage_limit', 429)
  if (code === 'subscription_sharing_unsupported_capability') return fault('unsupported')
  if (code === 'invalid_client') return fault('invalid_client')
  if (code === 'model_not_found') return fault('invalid_model')
  if (code === 'context_length_exceeded') return fault('invalid_input')
  if (code === 'subscription_sharing_invalid_user' || status === 401) return fault('signed_out', 401)
  if (status === 403) return fault('forbidden')
  if (status === 429) return fault('rate_limit')
  return fault('unavailable')
}

async function* chunks(response, limit) {
  if (!response.body || Number(response.headers.get('content-length')) > limit) throw malformed()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for await (const chunk of response.body) {
    limit -= chunk.byteLength
    if (limit < 0) throw malformed()
    yield decoder.decode(chunk, { stream: true })
  }
  yield decoder.decode()
}
async function readJson(response) {
  // Some admission failures are status-only. Keep the HTTP error even when
  // the issuer did not include a JSON error document.
  if (!response.body && !response.ok) return null
  let text = ''
  for await (const chunk of chunks(response, 1_000_000)) text += chunk
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

async function readResponse(response) {
  // SSE delimiters can cross byte chunks. Keep partial text private until the
  // terminal event confirms success, including when usage limits arrive late.
  let buffer = ''
  let answer = ''
  let fields = []
  for await (const chunk of chunks(response, 8_000_000)) {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (let line of lines) {
      if (line.endsWith('\r')) line = line.slice(0, -1)
      if (line.startsWith('data:')) fields.push(line.slice(5).trimStart())
      if (line || !fields.length) continue
      const raw = fields.join('\n')
      fields = []
      let event
      try {
        event = JSON.parse(raw)
      } catch {
        throw malformed()
      }
      if (event?.type === 'response.output_text.delta' || event?.type === 'response.refusal.delta') {
        if (typeof event.delta !== 'string') throw malformed()
        answer += event.delta
        if (answer.length > 128_000) throw malformed()
      } else if (event?.type === 'response.completed') {
        if (event.response?.error) throw providerFault(response, event.response)
        if (!answer.trim() || (event.response?.status && event.response.status !== 'completed'))
          throw malformed()
        return answer.trim()
      } else if (event?.type === 'response.failed' || event?.type === 'error') {
        throw providerFault(response, event.response ?? event)
      } else if (event?.type === 'response.incomplete') {
        throw malformed()
      }
    }
  }
  throw malformed()
}

function decodePart(encoded) {
  const buffer = Buffer.from(encoded, 'base64url')
  if (encoded !== buffer.toString('base64url')) throw failure()
  return JSON.parse(buffer.toString('utf8'))
}

async function validateIdentity(jwt, clientId, nonce, fetchOpenAI) {
  if (!bounded(jwt, 32768)) throw failure()
  try {
    const parts = jwt.split('.')
    if (parts.length !== 3 || !parts.every((item) => /^[a-zA-Z0-9_-]+$/.test(item))) throw failure()
    const [header, payload, signature] = parts
    const info = decodePart(header)
    if (info.alg !== 'RS256' || !bounded(info.kid, 256) || info.crit || info.jku || info.jwk) throw failure()
    const response = await fetchOpenAI(ISSUER + '/.well-known/jwks.json')
    const jwks = await readJson(response)
    if (!response.ok || !Array.isArray(jwks?.keys)) throw failure()
    const jwk = jwks.keys.find(
      (k) =>
        k.kid === info.kid && k.kty === 'RSA' && (!k.use || k.use === 'sig') && (!k.alg || k.alg === 'RS256'),
    )
    if (!jwk) throw failure()
    const key = createPublicKey({ key: jwk, format: 'jwk' })
    if (
      key.asymmetricKeyDetails.modulusLength < 2048 ||
      !verify('RSA-SHA256', Buffer.from(header + '.' + payload), key, Buffer.from(signature, 'base64url'))
    )
      throw failure()
    const claims = decodePart(payload)
    const now = Date.now() / 1000
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    if (
      claims.iss !== ISSUER ||
      !aud.includes(clientId) ||
      claims.nonce !== nonce ||
      ((aud.length > 1 || claims.azp !== undefined) && claims.azp !== clientId) ||
      !Number.isFinite(claims.exp) ||
      claims.exp <= now ||
      !Number.isFinite(claims.iat) ||
      claims.iat > now + 60 ||
      (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + 60)) ||
      !bounded(claims.sub, 512)
    )
      throw failure()
    return { subject: claims.sub, email: bounded(claims.email, 320) ? claims.email : undefined }
  } catch {
    throw failure()
  }
}

function credentials(body, previous) {
  // A verified identity, plan permission and permission to renew a session are
  // separate grants. Keep no renewable secret unless offline_access was granted.
  const scopes = typeof body?.scope === 'string' ? body.scope.split(/\s+/) : previous?.scopes
  const renewable = scopes?.includes('offline_access')
  if (
    !scopes ||
    !bounded(body?.access_token, 65536) ||
    (renewable && !bounded(body?.refresh_token, 65536)) ||
    typeof body.token_type !== 'string' ||
    body.token_type.toLowerCase() !== 'bearer' ||
    !Number.isFinite(body.expires_in) ||
    body.expires_in <= 0 ||
    body.expires_in > 86400
  )
    throw failure()
  return {
    accessToken: body.access_token,
    refreshToken: renewable ? body.refresh_token : undefined,
    idToken: previous?.idToken ?? body.id_token,
    scopes,
    expires: Date.now() + body.expires_in * 1000,
  }
}

export function createOpenAI(fetchImpl = fetch) {
  const send = (url, options = {}) =>
    fetchImpl(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      ...options,
    })
  const form = (url, fields, timeout = 15_000) =>
    send(url, {
      method: 'POST',
      body: new URLSearchParams(fields),
      signal: AbortSignal.timeout(timeout),
    })
  async function exchange(attempt, account) {
    const { code, clientId, error } = attempt.callback
    if (error === 'access_denied') throw new Fault('login_cancelled')
    const expected = account?.clientId ?? attempt.retryClientId
    if (error != null || !bounded(code) || (expected && clientId !== undefined && clientId !== expected))
      throw failure()
    const issued = expected ?? clientId
    if (!validClient(issued)) throw failure()
    const response = await form(TOKEN, {
      grant_type: 'authorization_code',
      client_id: issued,
      code,
      code_verifier: attempt.verifier,
      redirect_uri: attempt.redirect,
      resource: API,
    })
    const json = await readJson(response)
    if (!response.ok) {
      if (json?.error === 'invalid_grant' || json?.error?.code === 'invalid_grant') {
        throw new Fault('login_failed', 400, { retryClientId: issued })
      }
      throw providerFault(response, json)
    }
    // Start the access lifetime on receipt, before fetching the signing keys.
    const tokens = credentials(json)
    const identity = await validateIdentity(tokens.idToken, issued, attempt.nonce, send)
    if (account && account.subject !== identity.subject) throw failure()
    return { ...identity, clientId: issued, tokens }
  }

  async function refresh(account) {
    const response = await form(TOKEN, {
      grant_type: 'refresh_token',
      client_id: account.clientId,
      refresh_token: account.tokens.refreshToken,
      resource: API,
    })
    const json = await readJson(response)
    if (!response.ok) {
      const code = typeof json?.error === 'string' ? json.error : json?.error?.code
      if (BAD_GRANT.has(code)) throw expired()
      throw providerFault(response, json)
    }
    return credentials(json, account.tokens)
  }

  async function revoke(account) {
    // Discovery is issuer-pinned. Never send the refresh token off origin.
    for (const wait of [0, 350, 1000]) {
      if (wait) await delay(wait)
      try {
        const config = await send(ISSUER + '/.well-known/openid-configuration', {
          signal: AbortSignal.timeout(4000),
        })
        if (!config.ok) {
          if (config.status >= 500) continue
          return false
        }
        const meta = await readJson(config)
        if (meta?.issuer !== ISSUER || meta.revocation_endpoint !== ISSUER + '/api/accounts/oauth/revoke')
          return false
        const result = await form(
          meta.revocation_endpoint,
          {
            token: account.tokens.refreshToken,
            token_type_hint: 'refresh_token',
            client_id: account.clientId,
          },
          4000,
        )
        await result.body?.cancel()
        if (result.status < 500) return result.status === 200
      } catch {
        /* A network failure during logout gets a bounded retry. */
      }
    }
    return false
  }

  async function models(tokens, signal) {
    const response = await send(API + '/models', {
      headers: { Authorization: 'Bearer ' + tokens.accessToken },
      signal,
    })
    const json = await readJson(response)
    if (!response.ok) throw providerFault(response, json)
    if (!Array.isArray(json?.models)) throw malformed()
    const visible = json.models
      .filter((m) => m?.visibility === 'list' && bounded(m.slug, 200))
      .map((m) => ({ id: m.slug, name: bounded(m.display_name, 200) ? m.display_name : m.slug }))
    if (!visible.length) throw new Fault('invalid_model')
    return visible
  }

  async function ask(tokens, model, messages, signal) {
    const instructions = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n')
    const input = messages.filter((m) => m.role !== 'system').map(({ role, content }) => ({ role, content }))
    const response = await send(API + '/responses', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tokens.accessToken },
      body: JSON.stringify({
        model,
        instructions: instructions || undefined,
        input,
        store: false,
        stream: true,
      }),
    })
    if (!response.ok) throw providerFault(response, await readJson(response))
    return readResponse(response)
  }
  return { exchange, refresh, revoke, models, ask }
}
