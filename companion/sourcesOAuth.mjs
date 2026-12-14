// Desktop public clients only. Endpoints and callbacks are fixed. Tokens are
// scoped to one service provider and are never forwarded across redirects.
import { createHash } from 'node:crypto'
import { Fault, secret } from './openai.mjs'

const providers = {
  google: {
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    exchange: 'https://oauth2.googleapis.com/token',
    profile: 'https://www.googleapis.com/oauth2/v2/userinfo',
    identity: 'https://www.googleapis.com/auth/userinfo.email',
    scopes: {
      mail: 'https://www.googleapis.com/auth/gmail.readonly',
      calendar: 'https://www.googleapis.com/auth/calendar.readonly',
      drive: 'https://www.googleapis.com/auth/drive.metadata.readonly',
    },
  },
  microsoft: {
    authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    exchange: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    profile: 'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName',
    identity: 'User.Read',
    scopes: { mail: 'Mail.Read', calendar: 'Calendars.Read', drive: 'Files.Read' },
  },
}

export const sourceExpiry = () => new Fault('expired', 401)
const denied = () => new Fault('denied', 403)
const loginFailed = () => new Fault('login_failed', 400)
const unavailable = () => new Fault('unavailable', 502)
const bounded = (value, max) =>
  typeof value === 'string' && value.trim() && value.length <= max && !/[\x00-\x1f\x7f]/.test(value)

function scopes(provider, services) {
  const api = providers[provider]
  return [api.identity, ...services.map((kind) => api.scopes[kind])]
}

export function authorization(origin, provider, client, services) {
  const state = secret()
  const verifier = secret()
  const redirect = origin + '/sources/' + provider + '/callback'
  const target = new URL(providers[provider].authorize)
  target.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: redirect,
    state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    ...(provider === 'google'
      ? {
          access_type: 'offline',
          scope: scopes(provider, services).join(' '),
          prompt: 'select_account consent',
        }
      : {
          response_mode: 'query',
          scope: ['offline_access', ...scopes(provider, services)].join(' '),
          prompt: 'select_account',
        }),
  }).toString()
  return { url: target.href, state, verifier, redirect }
}

async function request(fetchImpl, url, options, refreshing) {
  try {
    options.signal.throwIfAborted()
    const response = await fetchImpl(url, {
      ...options,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
    })
    const chunks = []
    let remaining = 256 * 1024
    if (response.body)
      for await (const part of response.body) {
        if ((remaining -= part.length) < 0) throw unavailable()
        chunks.push(part)
      }
    options.signal.throwIfAborted()
    let data
    try {
      data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      /* Status only. */
    }
    if (response.status === 429) throw new Fault('rate_limited', 429)
    if (response.status >= 500) throw unavailable()
    if (!response.ok) {
      if (
        data?.error === 'invalid_grant' ||
        data?.error === 'interaction_required' ||
        data?.error === 'login_required' ||
        response.status === 401
      )
        throw refreshing ? sourceExpiry() : loginFailed()
      if (response.status === 403 || data?.error === 'access_denied' || data?.error === 'consent_required')
        throw denied()
      throw loginFailed()
    }
    if (!data || typeof data !== 'object') throw unavailable()
    return data
  } catch (error) {
    options.signal.throwIfAborted()
    if (error instanceof Fault) throw error
    throw unavailable()
  }
}

function checkScopes(provider, services, scope) {
  // RFC 6749 permits omission when a grant is identical to the request.
  if (scope === undefined) return
  if (!bounded(scope, 8192)) throw denied()
  const granted = scope
    .split(/ +/)
    .map((s) =>
      provider === 'microsoft'
        ? s.replace(/^https:\/\/graph\.microsoft\.com\//i, '').toLowerCase()
        : s === 'email'
          ? providers.google.identity
          : s,
    )
  if (
    !scopes(provider, services).every((s) => granted.includes(provider === 'microsoft' ? s.toLowerCase() : s))
  )
    throw denied()
}

// For every new access token, bind it to the account returned by the fixed
// provider profile endpoint. Do not trust email as an identifier or decode
// unverified ID tokens. An account mismatch must stop before the first page.
async function identify(provider, token, fetchImpl, signal, refreshing) {
  const profile = await request(
    fetchImpl,
    providers[provider].profile,
    {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      signal,
    },
    refreshing,
  )
  if (!bounded(profile.id, 512)) throw loginFailed()
  const label = provider === 'google' ? profile.email : profile.mail || profile.userPrincipalName
  if (!bounded(label, 512) || profile.verified_email === false) throw loginFailed()
  return { subject: profile.id, label }
}

export async function obtainTokens({ provider, services, client, attempt, account, fetchImpl, signal }) {
  const refreshing = !attempt
  const body = new URLSearchParams({
    client_id: client.clientId,
    ...(provider === 'google' ? { client_secret: client.clientSecret } : {}),
    ...(refreshing
      ? { grant_type: 'refresh_token', refresh_token: account.refresh }
      : {
          grant_type: 'authorization_code',
          code: attempt.code,
          redirect_uri: attempt.redirect,
          code_verifier: attempt.verifier,
        }),
  })
  const data = await request(
    fetchImpl,
    providers[provider].exchange,
    { method: 'POST', body, signal },
    refreshing,
  )
  const refresh = data.refresh_token ?? (refreshing ? account.refresh : null)
  if (
    !bounded(data.access_token, 32768) ||
    !bounded(refresh, 32768) ||
    typeof data.token_type !== 'string' ||
    data.token_type.toLowerCase() !== 'bearer' ||
    !Number.isSafeInteger(data.expires_in) ||
    data.expires_in < 1 ||
    data.expires_in > 86400
  )
    throw loginFailed()
  checkScopes(provider, services, data.scope)
  const expires = Date.now() + data.expires_in * 1000
  const identity = await identify(provider, data.access_token, fetchImpl, signal, refreshing)
  if (account && account.subject !== identity.subject) throw new Fault('wrong_account', 409)
  return { ...identity, access: data.access_token, refresh, expires }
}
