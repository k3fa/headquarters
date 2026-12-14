// OAuth credentials and authenticated cursors are managed by sources.mjs.
// Every read is scoped to the current user. Never dereference URLs in mail,
// events or files, follow redirects, or include upstream details in errors.
import { createHash } from 'node:crypto'
import { Fault } from './openai.mjs'

const graph = 'https://graph.microsoft.com'
const google = 'https://www.googleapis.com'
const gmail = 'https://gmail.googleapis.com/gmail/v1/users/me/messages'
const calendar = google + '/calendar/v3'
const unavailable = () => new Fault('unavailable', 502)
const invalid = () => new Fault('invalid_input', 400)
const tooLarge = Symbol()
const plain = (s, max = 1024) => (typeof s === 'string' ? s.slice(0, max).toWellFormed().trim() : '')
function key(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}
function id(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 2048 ||
    /[\x00-\x1f\x7f]/.test(value) ||
    value === '.' ||
    value === '..'
  )
    throw unavailable()
  return value
}
function list(value) {
  if (!Array.isArray(value)) throw unavailable()
  return value
}
function date(value) {
  const t = Date.parse(value)
  if (!Number.isFinite(t)) throw unavailable()
  return t
}
function query(base, args) {
  return base + '?' + new URLSearchParams(args)
}
function cursorState(cursor, type) {
  if (!cursor) return {}
  try {
    if (typeof cursor !== 'string' || cursor.length > 98304 || !/^[\w-]+$/.test(cursor)) throw invalid()
    const state = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (state.type !== type) throw invalid()
    return state
  } catch {
    throw invalid()
  }
}
function continuation(value) {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string' || value.length > 16384 || /[\x00-\x1f\x7f]/.test(value)) throw unavailable()
  return value
}

// Graph can return a /users/{id} or /drives/{id} link instead of /me.
// Use only its paging information and reconstruct the identical /me resource.
function graphUrl(path, params, link) {
  const base = graph + '/v1.0/me' + path
  if (!link) return query(base, params)
  const url = new URL(continuation(link))
  if (
    url.origin !== graph ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams.keys()].some((name) => name.toLowerCase() === 'access_token')
  )
    throw unavailable()
  let suffix = decodeURIComponent(url.pathname).replace(/^\/v1\.0\/(me|users\/[^/]+)/, '')
  if (path === '/drive/root/delta') suffix = suffix.replace(/^\/v1\.0\/drives\/[^/]+\//, '/drive/')
  // OneDrive sometimes returns delta(token='...') as part of the path.
  const match = suffix.match(/^\/drive\/root\/delta\(token='([^']+)'\)$/)
  if (path === '/drive/root/delta' && match) {
    return base + "(token='" + encodeURIComponent(match[1]) + "')" + url.search
  }
  suffix = suffix.replace(/\/calendarview$/i, '/calendarView')
  if (suffix !== decodeURIComponent(path) || !url.search) throw unavailable()
  return base + url.search
}
function graphNext(path, value) {
  const link = continuation(value)
  return link && graphUrl(path, {}, link)
}

async function json(response, limit) {
  if (!response.body) throw unavailable()
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel()
    throw tooLarge
  }
  const chunks = []
  for await (const chunk of response.body) {
    limit -= chunk.byteLength
    if (limit < 0) throw tooLarge
    chunks.push(chunk)
  }
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable()
  return value
}

function reader({ provider, service, token, signal, fetchImpl, cursor }) {
  const headers = { Authorization: 'Bearer ' + token, Accept: 'application/json' }
  if (provider === 'microsoft') {
    headers.Prefer =
      service === 'drive'
        ? 'odata.maxpagesize=200'
        : service === 'mail'
          ? 'IdType="ImmutableId", outlook.body-content-type="text"'
          : 'IdType="ImmutableId", outlook.timezone="UTC"'
  }
  return async (url, { optional = false, limit = 8_000_000 } = {}) => {
    signal.throwIfAborted()
    const target = new URL(url)
    const expected = provider === 'microsoft' ? graph : service === 'mail' ? new URL(gmail).origin : google
    if (target.origin !== expected || target.username || target.password || target.hash) throw unavailable()
    const res = await fetchImpl(url, { method: 'GET', redirect: 'error', headers, signal })
    if (res.ok) return json(res, limit)
    if (res.status === 403) {
      // Google reports some quota failures as 403 rather than 429.
      const metadata = await json(res, 64000).catch(() => null)
      const reason = metadata?.error?.errors?.[0]?.reason
      if (
        ['rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded', 'quotaExceeded'].includes(reason)
      )
        throw new Fault('rate_limited', 429)
      throw new Fault('denied', 403)
    }
    await res.body?.cancel()
    if (res.status === 401) throw new Fault('expired', 401)
    if (res.status === 404 && optional) return null
    if (res.status === 429 || (res.status === 503 && res.headers.has('retry-after')))
      throw new Fault('rate_limited', 429)
    // A removed calendar or an expired page token requires fresh discovery.
    // Do not leave a retry loop pinned to a stale page indefinitely.
    if (cursor && [400, 404, 410].includes(res.status)) throw invalid()
    throw unavailable()
  }
}

// Convert HTML-only messages into inert, bounded text without a browser or a
// DOM. Skip scripts and styles and never parse or fetch remote resources.
function htmlText(html) {
  const entities = { lt: '<', gt: '>', amp: '&', nbsp: ' ', quot: '"', apos: "'" }
  const pieces = []
  let pos = 0,
    size = 0
  html = html.slice(0, 500_000)
  while (pos < html.length && size < 100_000) {
    const start = html.indexOf('<', pos)
    const end = start < 0 ? -1 : html.indexOf('>', start + 1)
    const part = html.slice(pos, end < 0 ? html.length : start)
    pieces.push(part)
    size += part.length
    if (end < 0) break
    pos = end + 1
    const tag = html
      .slice(start + 1, end)
      .trim()
      .toLowerCase()
      .split(/[\s/]/, 1)[0]
    if (tag === 'script' || tag === 'style' || tag === 'head') {
      // A less-than sign inside a script is not necessarily an opening tag.
      const close = new RegExp('</' + tag + '\\s*>', 'ig')
      close.lastIndex = pos
      if (!close.test(html)) break
      pos = close.lastIndex
    } else if (['div', 'br', 'p', 'li', 'tr', 'td', 'blockquote'].includes(tag)) pieces.push('\n')
  }
  return pieces
    .join('')
    .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|lt|gt|amp|nbsp|quot|apos);/gi, (literal, key) => {
      if (!key.startsWith('#')) return entities[key.toLowerCase()]
      const n = /^#x/i.test(key) ? Number.parseInt(key.slice(2), 16) : Number(key.slice(1))
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : literal
    })
    .replace(/\n{3,}/g, '\n\n')
}

const header = (p, name) => p?.headers?.find((h) => h?.name?.toLowerCase() === name)?.value
// Gmail can preserve RFC 2047 encoded words in display headers.
function displayHeader(payload, name) {
  return plain(
    plain(header(payload, name), 8192)
      .replace(/(\?=)[ \t\r\n]+(?==\?)/g, '$1')
      .replace(/=\?([\w.-]{1,64})\?([bq])\?([^?\r\n]{1,4096})\?=/gi, (word, charset, encoding, raw) => {
        try {
          const bytes =
            encoding.toLowerCase() === 'b'
              ? Buffer.from(raw, 'base64')
              : Buffer.from(
                  raw
                    .replace(/_/g, ' ')
                    .replace(/=([\da-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))),
                  'latin1',
                )
          return new TextDecoder(charset, { fatal: true }).decode(bytes) || word
        } catch {
          return word
        }
      }),
  )
}
function gmailText(payload) {
  // Never request attachmentId data or descend into forwarded .eml parts.
  const stack = [payload]
  let html = ''
  while (stack.length) {
    const part = stack.pop()
    if (!part || part.filename || /^\s*attachment/i.test(header(part, 'content-disposition'))) continue
    const mime = part.mimeType?.toLowerCase()
    if (mime?.startsWith('multipart/') && Array.isArray(part.parts)) {
      for (let i = part.parts.length - 1; i >= 0; i--) stack.push(part.parts[i])
    } else if ((mime === 'text/plain' || (mime === 'text/html' && !html)) && part.body?.data) {
      const charset = header(part, 'content-type')?.match(/charset\s*=\s*"?([\w.-]+)/i)?.[1]
      let decoder
      try {
        decoder = new TextDecoder(charset || 'utf-8')
      } catch {
        decoder = new TextDecoder()
      }
      const text = decoder.decode(Buffer.from(part.body.data.slice(0, 700_000), 'base64url')).trim()
      if (mime === 'text/plain' && text) return text
      if (mime === 'text/html') html = text
    }
  }
  return htmlText(html)
}
async function gmailPage(get, { page }) {
  const result = await get(
    query(gmail, { maxResults: 20, includeSpamTrash: true, ...(page && { pageToken: page }) }),
  )
  const messages = list(result.messages ?? (result.resultSizeEstimate === 0 ? [] : null))
  const items = []
  async function read({ id: messageID }) {
    const path = gmail + '/' + encodeURIComponent(id(messageID))
    let m
    try {
      m = await get(path + '?format=full', { optional: true, limit: 4_000_000 })
    } catch (e) {
      if (e !== tooLarge) throw e
      m = await get(
        path + '?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date',
        { optional: true },
      )
    }
    if (!m) return null // A message was removed between list and get.
    if (m.id !== messageID) throw unavailable()
    const labels = new Set(list(m.labelIds ?? []))
    const mailbox =
      [
        ['TRASH', 'Trash'],
        ['SPAM', 'Spam'],
        ['DRAFT', 'Drafts'],
        ['INBOX', 'Inbox'],
        ['SENT', 'Sent'],
      ].find(([label]) => labels.has(label))?.[1] ?? 'Archive'
    const received = Number(m.internalDate)
    const at =
      Number.isSafeInteger(received) && Number.isFinite(new Date(received).getTime())
        ? received
        : Date.parse(header(m.payload, 'date')) || 0
    return {
      id: key(m.id),
      title: displayHeader(m.payload, 'subject') || '(No subject)',
      text: plain(gmailText(m.payload) || m.snippet, 20000),
      from: displayHeader(m.payload, 'from'),
      at,
      unread: labels.has('UNREAD'),
      mailbox,
    }
  }
  for (let i = 0; i < messages.length; i += 4) {
    const batch = await Promise.all(messages.slice(i, i + 4).map(read))
    items.push(...batch.filter(Boolean))
  }
  const next = continuation(result.nextPageToken)
  return { items, state: next && { page: next } }
}

async function outlookPage(get, { page, folders }) {
  // Outlook localizes default folder names. Compare stable folder IDs to
  // prevent deleted and junk items from looking like fresh work.
  if (!folders) {
    folders = []
    for (const [name, label] of [
      ['junkemail', 'Spam'],
      ['deleteditems', 'Trash'],
      ['drafts', 'Drafts'],
      ['sentitems', 'Sent'],
      ['outbox', 'Outbox'],
      ['inbox', 'Inbox'],
      ['archive', 'Archive'],
    ]) {
      const folder = await get(graphUrl('/mailFolders/' + name, { $select: 'id' }), { optional: true })
      if (folder) folders.push([id(folder.id), label])
    }
  }
  const names = new Map(folders)
  const path = '/messages'
  const url = graphUrl(
    path,
    {
      $top: 20,
      $orderby: 'receivedDateTime desc',
      $select:
        'id,subject,from,receivedDateTime,sentDateTime,createdDateTime,isRead,isDraft,parentFolderId,body,bodyPreview',
    },
    page,
  )
  let result
  let fullSelection
  try {
    result = await get(url, { limit: 12_000_000 })
  } catch (e) {
    if (e !== tooLarge) throw e
    const smaller = new URL(url)
    fullSelection = smaller.searchParams.get('$select')
    if (!fullSelection?.includes(',body,')) throw unavailable()
    smaller.searchParams.set('$select', fullSelection.replace(',body,', ','))
    result = await get(smaller.href)
  }
  const items = list(result.value).map((m) => {
    const sender = m.from?.emailAddress
    const from =
      sender?.name && sender.address
        ? sender.name + ' <' + sender.address + '>'
        : sender?.name || sender?.address
    const content = typeof m.body?.content === 'string' ? m.body.content : ''
    const body = m.body?.contentType?.toLowerCase() === 'html' ? htmlText(content) : content
    return {
      id: key(id(m.id)),
      title: plain(m.subject) || '(No subject)',
      text: plain(body || m.bodyPreview, 20000),
      from: plain(from),
      at: date(m.receivedDateTime || m.sentDateTime || m.createdDateTime),
      unread: m.isRead === false,
      mailbox: m.isDraft ? 'Drafts' : names.get(m.parentFolderId) || 'Mail',
    }
  })
  let next = graphNext(path, result['@odata.nextLink'])
  if (next && fullSelection) {
    // Only the oversized page falls back to previews.
    const full = new URL(next)
    full.searchParams.set('$select', fullSelection)
    next = full.href
  }
  return { items, state: next && { page: next, folders } }
}

// Keep floating dates in the same representation as EventKit: local
// midnight to exclusive local midnight, not multiples of 86,400 seconds.
function midnight(ymd) {
  if (!/^\d{4}-\d\d-\d\d$/.test(ymd)) throw unavailable()
  return date(ymd + 'T00:00:00')
}
function graphTime(value, allDay, originalZone) {
  const s = value.dateTime
  // Outlook is asked for UTC. Its UTC timestamps usually omit the Z.
  const t = date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : s + 'Z')
  if (!allDay) return t
  if (/T00:00:00(?:\.0+)?(?:Z)?$/.test(s)) return midnight(s.slice(0, 10))
  // Exchange may convert local midnight to UTC even for an all-day event.
  // Use the original IANA zone when available. For Windows zone names,
  // recover the calendar day from the UTC midnight offset.
  if (originalZone) {
    try {
      const fmt = new Intl.DateTimeFormat('sv-SE', {
        timeZone: originalZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
      return midnight(fmt.format(t))
    } catch {
      /* Windows zones are not portable IANA names. */
    }
  }
  const east =
    /^(New Zealand|Fiji|Tonga|Samoa|Line Islands|Chatham Islands|Kamchatka|Russia Time Zone 11|UTC\+(12|13|14))/.test(
      originalZone,
    )
  const day = new Date(t + (east ? 14 : 12) * 3600_000).toISOString().slice(0, 10)
  return midnight(day)
}

function windowBounds(now) {
  const middle = new Date(now)
  const edge = (n) => new Date(middle.getFullYear(), middle.getMonth() + n, middle.getDate()).toISOString()
  return [edge(-25), edge(25)]
}

async function googleCalendars(get, page) {
  const result = await get(
    query(calendar + '/users/me/calendarList', {
      maxResults: 6,
      showHidden: true,
      fields: 'kind,items(id,summary,summaryOverride,accessRole,deleted),nextPageToken',
      ...(page && { pageToken: page }),
    }),
  )
  const rows = list(result.items ?? (result.kind === 'calendar#calendarList' ? [] : null))
  return {
    calendars: rows
      .filter((row) => !row.deleted && !['none', 'freeBusyReader'].includes(row.accessRole))
      .map((c) => ({ id: id(c.id), name: plain(c.summaryOverride || c.summary) })),
    listPage: continuation(result.nextPageToken),
  }
}

async function googleEvents(get, c, [from, to], page) {
  const path = calendar + '/calendars/' + encodeURIComponent(id(c.id)) + '/events'
  const result = await get(
    query(path, {
      timeMin: from,
      timeMax: to,
      singleEvents: true,
      timeZone: 'UTC',
      showDeleted: false,
      maxResults: 200,
      fields: 'kind,items(id,status,summary,start,end,location),nextPageToken',
      ...(page && { pageToken: page }),
    }),
  )
  const items = list(result.items ?? (result.kind === 'calendar#events' ? [] : null))
    .filter((e) => e.status !== 'cancelled')
    .map((e) => {
      const allDay = !!e.start.date
      const at = allDay ? midnight(e.start.date) : date(e.start.dateTime)
      const end = allDay ? midnight(e.end.date) : date(e.end.dateTime)
      return {
        id: key(c.id, id(e.id)),
        title: plain(e.summary) || 'Untitled event',
        at,
        end,
        allDay,
        location: plain(e.location),
        calendar: c.name,
      }
    })
  return { items, page: continuation(result.nextPageToken) }
}

async function outlookCalendars(get, page) {
  const path = '/calendars'
  const result = await get(graphUrl(path, { $top: 6, $select: 'id,name' }, page))
  return {
    calendars: list(result.value).map((c) => ({ id: id(c.id), name: plain(c.name) })),
    listPage: graphNext(path, result['@odata.nextLink']),
  }
}
async function outlookEvents(get, c, [from, to], page) {
  const path = '/calendars/' + encodeURIComponent(id(c.id)) + '/calendarView'
  const result = await get(
    graphUrl(
      path,
      {
        startDateTime: from,
        endDateTime: to,
        $top: 200,
        $select:
          'id,subject,isCancelled,isAllDay,start,end,originalStartTimeZone,originalEndTimeZone,location',
      },
      page,
    ),
  )
  const items = list(result.value)
    .filter((e) => !e.isCancelled)
    .map((e) => {
      const allDay = e.isAllDay === true
      return {
        id: key(c.id, id(e.id)),
        title: plain(e.subject) || 'Untitled event',
        at: graphTime(e.start, allDay, e.originalStartTimeZone),
        end: graphTime(e.end, allDay, e.originalEndTimeZone || e.originalStartTimeZone),
        allDay,
        location: plain(e.location?.displayName),
        calendar: c.name,
      }
    })
  return { items, page: graphNext(path, result['@odata.nextLink']) }
}

// The outer list and each recurrence-expanded calendar have independent
// continuation tokens. Freeze the date interval for this entire traversal.
async function calendarPage(get, { calendars = [], listPage, page, bounds }, provider, now) {
  const isGoogle = provider === 'google'
  bounds ??= windowBounds(now)
  if (!calendars.length) {
    const batch = await (isGoogle ? googleCalendars : outlookCalendars)(get, listPage)
    calendars = batch.calendars
    listPage = batch.listPage
  }
  let items = []
  if (calendars.length) {
    const batch = await (isGoogle ? googleEvents : outlookEvents)(get, calendars[0], bounds, page)
    items = batch.items
    page = batch.page
    if (!page) calendars.shift()
  }
  return { items, state: (calendars.length || listPage) && { bounds, calendars, listPage, page } }
}

async function googleFiles(get, { page }) {
  const result = await get(
    query(google + '/drive/v3/files', {
      pageSize: 200,
      spaces: 'drive',
      includeItemsFromAllDrives: true,
      supportsAllDrives: true,
      orderBy: 'modifiedTime desc',
      q: "trashed = false and mimeType != 'application/vnd.google-apps.folder'",
      fields: 'kind,nextPageToken,incompleteSearch,files(id,name,modifiedTime)',
      ...(page && { pageToken: page }),
    }),
  )
  if (result.incompleteSearch) throw unavailable()
  const files = list(result.files ?? (result.kind === 'drive#fileList' ? [] : null))
  // Drive exposes parent IDs, not display paths. Do not request content or
  // initiate a network request for each file's parent.
  const items = files.map((f) => ({
    id: key(id(f.id)),
    title: plain(f.name),
    at: date(f.modifiedTime),
    folder: 'Google Drive',
  }))
  const next = continuation(result.nextPageToken)
  return { items, state: next && { page: next } }
}

async function oneDrive(get, { page }) {
  // Delta without a starting token enumerates the entire drive recursively.
  // Ignore its final deltaLink: the caller reconciles full sweeps.
  const path = '/drive/root/delta'
  const result = await get(
    graphUrl(
      path,
      { $select: 'id,name,parentReference,lastModifiedDateTime,file,folder,deleted,root,package,remoteItem' },
      page,
    ),
  )
  const items = list(result.value)
    .filter((f) => !f.deleted && !f.root && !f.folder && !f.remoteItem?.folder)
    .map((f) => {
      const folder = f.parentReference?.path?.split('root:')[1]
      return {
        id: key(id(f.id)),
        title: plain(f.name),
        at: date(f.lastModifiedDateTime),
        folder: plain(folder) || 'OneDrive',
      }
    })
  const next = graphNext(path, result['@odata.nextLink'])
  return { items, state: next && { page: next } }
}

export async function readSourcePage({
  provider,
  service,
  token,
  cursor = '',
  signal,
  fetchImpl = fetch,
  now = Date.now(),
}) {
  if (
    !['microsoft', 'google'].includes(provider) ||
    !['mail', 'calendar', 'drive'].includes(service) ||
    typeof token !== 'string' ||
    !token ||
    /\s/.test(token) ||
    typeof cursor !== 'string'
  )
    throw invalid()
  const type = provider + '/' + service
  const state = cursorState(cursor, type)
  const controller = new AbortController()
  const deadline = AbortSignal.timeout(35_000)
  const active = AbortSignal.any([controller.signal, deadline, ...(signal ? [signal] : [])])
  try {
    const get = reader({ provider, service, token, signal: active, fetchImpl, cursor })
    const readers =
      provider === 'google'
        ? { mail: gmailPage, calendar: calendarPage, drive: googleFiles }
        : { mail: outlookPage, calendar: calendarPage, drive: oneDrive }
    const batch = await readers[service](get, state, provider, now)
    active.throwIfAborted()
    const next = batch.state
      ? Buffer.from(JSON.stringify({ type, ...batch.state })).toString('base64url')
      : ''
    if (next.length > 98304 || (next && next === cursor)) throw unavailable()
    return { items: batch.items, next }
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    if (deadline.aborted) throw new Fault('timeout', 504)
    throw error instanceof Fault ? error : unavailable()
  } finally {
    controller.abort()
  }
}
