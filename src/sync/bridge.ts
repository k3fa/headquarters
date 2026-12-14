import { combinedSignals } from '../providers'
import { z } from 'zod'
import { nativeRequest } from '../desktop'
import type { Connection, SyncKind, SyncProvider, SyncItem } from './types'

export type Cloud = Exclude<SyncProvider, 'mac'>
export type NewSource = Pick<Connection, 'id' | 'provider' | 'kind' | 'accountId' | 'label'>
export const kinds: SyncKind[] = ['mail', 'calendar', 'drive']
export const names = { mail: 'Mail', calendar: 'Calendar', drive: 'Drive' }
export const brands = { google: 'Google', microsoft: 'Microsoft', mac: 'Mac' }
export const labels = { mail: 'message', calendar: 'event', drive: 'file' }
export const kind = z.enum(['mail', 'calendar', 'drive'])
const identifier = z.string().min(1).max(512)
export const choice = z.object({ id: identifier, label: z.string().min(1).max(1024) })
export type Choice = z.infer<typeof choice>
const account = choice.extend({ provider: z.enum(['google', 'microsoft']), services: z.array(kind).min(1) })
export const errorCode = (error: unknown) => {
  const code = error instanceof Error ? error.message : String(error)
  return [
    'busy',
    'cancelled',
    'denied',
    'mailClosed',
    'timeout',
    'missing',
    'storage',
    'staleCursor',
    'invalid_input',
    'invalid',
    'rate_limited',
    'expired',
    'login_failed',
    'wrong_account',
    'already_connected',
    'offline',
    'unsupported',
    'stale',
  ].includes(code)
    ? code
    : 'unavailable'
}
export function problem(code: string, service?: SyncKind, mac = false) {
  switch (code) {
    case 'mailClosed':
      return 'Open Apple Mail, then try again.'
    case 'busy':
      return 'Another request is in progress. Try again in a moment.'
    case 'missing':
      return 'This account or folder is no longer available. Reconnect it to resume syncing.'
    case 'storage':
      return 'Couldn’t save changes on this device. Check available storage and try again.'
    case 'timeout':
      return 'The request timed out. Try again.'
    case 'denied':
      return mac
        ? service === 'mail'
          ? 'In System Settings → Privacy & Security → Automation, allow Headquarters to read Mail.'
          : service === 'calendar'
            ? 'In System Settings → Privacy & Security → Calendars, give Headquarters full access to read your calendars.'
            : 'This folder is unavailable. Check Files and Folders in System Settings → Privacy & Security.'
        : 'Access was declined. Allow read access to the services you want to sync.'
    case 'expired':
      return 'Sign in again to refresh this account.'
    case 'already_connected':
      return 'This account is connected. Disconnect it first to change the services you sync.'
    case 'wrong_account':
      return 'Choose the original account to reconnect.'
    case 'rate_limited':
      return 'The provider is limiting requests. Headquarters will try again later.'
    case 'cancelled':
      return 'Sign-in canceled.'
    case 'stale':
      return 'Your workspace changed. Reopen Connections and try again.'
    case 'offline':
      return 'Reconnect to the internet to sync this account.'
    default:
      return mac
        ? 'Couldn’t read this source. Check access on your Mac and try again.'
        : 'Couldn’t reach the account. Check your connection and try again.'
  }
}
export const source = (provider: SyncProvider, account: Choice, kind: SyncKind): NewSource => ({
  id: [provider, kind, account.id].join(':'),
  accountId: account.id,
  label: account.label,
  provider,
  kind,
})
export function groupID(s: NewSource) {
  return s.provider === 'mac' ? s.id : s.provider + ':' + s.accountId
}

export async function accounts(service: 'mail' | 'calendar') {
  const data = await nativeRequest({ action: service === 'mail' ? 'mailAccounts' : 'calendarAccounts' })
  return z.object({ accounts: z.array(choice) }).parse(data).accounts
}

// Only the authenticated loopback companion handles tokens and redirects.
async function request(route: string, body: object, signal?: AbortSignal) {
  if (location.origin !== 'http://127.0.0.1:4317') throw Error('unsupported')
  const timeout = AbortSignal.timeout(135000)
  const { signal: combined, release } = combinedSignals(signal ? [signal, timeout] : [timeout])
  try {
    const result = await fetch('/api/headquarters/sources/' + route, {
      method: 'POST',
      mode: 'same-origin',
      referrerPolicy: 'strict-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-Headquarters': 'headquarters-v1' },
      body: JSON.stringify(body),
      signal: combined,
    })
    const data = await result.json()
    if (data?.service !== 'headquarters-v1') throw Error('unavailable')
    if (!result.ok) throw Error(data.error)
    return data
  } finally {
    release()
  }
}
export async function signIn(provider: Cloud, services: SyncKind[], signal: AbortSignal, accountId?: string) {
  const { id } = z.object({ id: identifier }).parse(await request('start', { provider, services, accountId }))
  const cancel = () => {
    void request('cancel', { id }).catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    if (signal.aborted) {
      cancel()
      throw Error('cancelled')
    }
    for (let n = 0; n < 300; n++) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      signal.throwIfAborted()
      const data = await request('poll', { id }, signal)
      if (data.pending === true) continue
      const a = account.parse(data.account)
      if (
        a.provider !== provider ||
        a.services.length !== services.length ||
        services.some((k) => !a.services.includes(k)) ||
        (accountId && a.id !== accountId)
      )
        throw Error('wrong_account')
      return services.map((k) => source(provider, a, k))
    }
    throw Error('timeout')
  } catch (e) {
    if (!signal.aborted) cancel()
    throw e
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}
export async function forget(s: NewSource) {
  if (s.provider !== 'mac') await request('disconnect', { accountId: s.accountId })
  else if (s.kind === 'drive') await nativeRequest({ action: 'forgetFolder', accountId: s.accountId })
}
const short = z.string().max(4096)
const timestamp = z.number().int().min(-62135596800000).max(253402300799999)
const base = z.object({ id: identifier, title: short, at: timestamp })
const schemas = {
  mail: base.extend({ text: z.string().max(20001), from: short, unread: z.boolean(), mailbox: short }),
  calendar: base.extend({ end: timestamp, allDay: z.boolean(), location: short, calendar: short }),
  drive: base.extend({ folder: z.string().max(32768) }),
}
const actions = { mail: 'mailPage', calendar: 'calendarPage', drive: 'drivePage' } as const
export async function readPage(s: Connection, signal: AbortSignal) {
  const { kind, accountId, cursor } = s
  const json =
    s.provider === 'mac'
      ? await nativeRequest({ action: actions[kind], accountId, cursor })
      : await request('page', { accountId, kind, cursor }, signal)
  const raw = z.object({ items: z.array(z.unknown()).max(10000), next: z.string().max(240_000) }).parse(json)
  if (raw.next && raw.next === cursor) throw Error('staleCursor')
  const items: SyncItem[] = raw.items.map((x) => schemas[kind].parse(x))
  return { items, next: raw.next }
}
