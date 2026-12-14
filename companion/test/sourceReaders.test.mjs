import test from 'node:test'
import assert from 'node:assert/strict'
import { readSourcePage } from '../sourceReaders.mjs'

const at = Date.parse('2026-11-01T12:00:00Z')
const token = 'fixture-auth'
const graph = 'https://graph.microsoft.com/v1.0/me'
const encode = (s) => Buffer.from(s).toString('base64url')
const html =
  '<head><style>ignored</style></head><p>Today &amp; tomorrow &#x1f30d;</p><img src="https://invalid.example/pixel"><script>discard()</script>'

// Inject the entire transport. No test can contact a real service.
function fixture(provider, service, handle) {
  const requests = []
  const fetchImpl = async (href, options) => {
    const url = new URL(href)
    requests.push({ url, options })
    const reply = await handle(url, options)
    return reply instanceof Response ? reply : Response.json(reply)
  }
  const read = (cursor = '', extra = {}) =>
    readSourcePage({ provider, service, token, cursor, now: at, fetchImpl, ...extra })
  function verify() {
    for (const { url, options } of requests) {
      assert.equal(
        url.origin,
        provider === 'microsoft'
          ? 'https://graph.microsoft.com'
          : service === 'mail'
            ? 'https://gmail.googleapis.com'
            : 'https://www.googleapis.com',
      )
      assert.equal(url.href.includes(token), false)
      assert.equal(options.method, 'GET')
      assert.equal(options.headers.Authorization, 'Bearer ' + token)
      assert.equal(options.redirect, 'error')
      assert.equal(options.body, undefined)
    }
  }
  return { read, requests, verify }
}

test('Gmail reads every page without a date filter, limits fan-out and drops attachments and missing messages', async () => {
  const messages = Array.from({ length: 47 }, (_, i) => ({ id: 'letter' + i }))
  let pending = 0,
    max = 0
  const { read, requests, verify } = fixture('google', 'mail', async (url) => {
    const name = url.pathname.split('/').pop()
    if (name === 'messages') {
      const offset = Number(url.searchParams.get('pageToken') || 0)
      return {
        messages: messages.slice(offset, offset + 20),
        nextPageToken: offset < 40 ? String(offset + 20) : undefined,
      }
    }
    pending++
    max = Math.max(max, pending)
    await new Promise((resolve) => setImmediate(resolve))
    pending--
    if (name === 'letter13') return new Response(null, { status: 404 })
    return {
      id: name,
      internalDate: String(at),
      labelIds: ['UNREAD', name === 'letter1' ? 'SPAM' : 'INBOX'],
      snippet: 'Preview',
      payload: {
        mimeType: 'multipart/mixed',
        headers: [
          { name: 'From', value: 'Someone' },
          { name: 'sUBJECT', value: 'Привет 👋' },
        ],
        parts: [
          { mimeType: 'text/plain', filename: 'file', body: { data: encode('secret attachment') } },
          {
            mimeType: 'text/plain',
            headers: [{ name: 'Content-Disposition', value: 'attachment' }],
            body: { data: encode('other attachment') },
          },
          {
            mimeType: 'message/rfc822',
            parts: [{ mimeType: 'text/plain', body: { data: encode('forwarded body') } }],
          },
          { mimeType: 'image/jpeg', body: { attachmentId: 'photo' } },
          {
            mimeType: 'multipart/alternative',
            parts: [
              { mimeType: 'text/html', body: { data: encode(html) } },
              { mimeType: 'text/plain', body: { data: encode('ありがとう\n' + '界'.repeat(19993) + '👋') } },
            ],
          },
        ],
      },
    }
  })
  let cursor = ''
  const all = []
  do {
    const batch = await read(cursor)
    all.push(...batch.items)
    cursor = batch.next
  } while (cursor)
  assert.equal(all.length, 46)
  assert.equal(new Set(all.map((m) => m.id)).size, 46)
  assert.equal(max, 4)
  assert.equal(requests.length, 50)
  for (const { url } of requests.filter((r) => r.url.pathname.endsWith('/messages'))) {
    assert.equal(url.searchParams.get('includeSpamTrash'), 'true')
    assert.equal(url.searchParams.has('q'), false)
    assert.equal(url.searchParams.has('labelIds'), false)
  }
  assert.match(all[0].id, /^[a-f0-9]{64}$/)
  assert.equal(all[0].at, at)
  assert.equal(all[0].unread, true)
  assert.equal(all[0].mailbox, 'Inbox')
  assert.equal(all[1].mailbox, 'Spam')
  assert.equal(all[1].from, 'Someone')
  assert.equal(all[1].title, 'Привет 👋')
  assert.ok(all[1].text.startsWith('ありがとう\n'))
  assert.ok(all[1].text.isWellFormed())
  assert.equal(all[1].text.length, 20000)
  verify()
})

test('Gmail returns inert text for HTML-only mail and uses metadata fallback for large payloads', async () => {
  const { read, requests, verify } = fixture('google', 'mail', (url) => {
    if (url.pathname.endsWith('messages')) return { messages: [{ id: 'html' }, { id: 'large' }] }
    if (url.pathname.endsWith('html'))
      return {
        id: 'html',
        labelIds: ['TRASH'],
        payload: { mimeType: 'text/html', body: { data: encode(html) } },
      }
    if (url.searchParams.get('format') === 'full')
      return new Response('oversize', { headers: { 'Content-Length': '4500000' } })
    return { id: 'large', internalDate: String(at), snippet: 'Visible', labelIds: ['SENT'] }
  })
  const { items } = await read()
  assert.equal(items[0].text, 'Today & tomorrow 🌍')
  assert.equal(items[0].mailbox, 'Trash')
  assert.equal(items[1].text, 'Visible')
  assert.equal(items[1].mailbox, 'Sent')
  assert.equal(requests.length, 4)
  assert.equal(requests.at(-1).url.searchParams.get('format'), 'metadata')
  verify()
})

test('Outlook reads all folders, reuses localized folder identifiers and chases only the current mailbox', async () => {
  const { read, requests, verify } = fixture('microsoft', 'mail', (url) => {
    if (url.pathname.includes('/mailFolders/')) return { id: url.pathname.split('/').pop() + '-id' }
    const second = url.searchParams.get('$skip') === '12'
    const message = {
      id: second ? 'm2' : 'm1',
      subject: 'Follow up',
      from: { emailAddress: { name: 'アキ', address: 'aki@example.invalid' } },
      parentFolderId: second ? 'junkemail-id' : 'inbox-id',
      receivedDateTime: '2026-11-01T12:00:00Z',
      isRead: false,
      body: { contentType: 'html', content: html },
      attachments: [{ name: 'secret.pdf' }],
    }
    return {
      value: [message],
      '@odata.nextLink': !second
        ? 'https://graph.microsoft.com/v1.0/users/mailbox/messages?$skip=12'
        : undefined,
    }
  })
  const first = await read()
  const second = await read(first.next)
  assert.equal(second.next, '')
  assert.equal(first.items[0].text, 'Today & tomorrow 🌍')
  assert.equal(first.items[0].from, 'アキ <aki@example.invalid>')
  assert.equal(first.items[0].at, at)
  assert.equal(first.items[0].mailbox, 'Inbox')
  assert.equal(second.items[0].mailbox, 'Spam')
  assert.equal(requests.length, 9)
  assert.equal(requests.at(-1).url.href, graph + '/messages?$skip=12')
  assert.match(requests.at(-1).options.headers.Prefer, /ImmutableId/)
  assert.equal(JSON.stringify([first, second]).includes('secret.pdf'), false)
  verify()
})

test('Google traverses both calendar list and instance pages with stable per-calendar IDs, frozen bounds, and floating all-day dates', async () => {
  const { read, requests, verify } = fixture('google', 'calendar', (url) => {
    const page = url.searchParams.get('pageToken')
    if (url.pathname.endsWith('calendarList')) {
      if (page === 'cal2') return { items: [{ id: 'shared', summary: 'Other' }] }
      return {
        items: [
          { id: 'organizer@example.invalid', summary: 'Main' },
          { id: 'blocked', accessRole: 'freeBusyReader' },
          { id: 'empty', summary: 'Empty' },
        ],
        nextPageToken: 'cal2',
      }
    }
    if (url.pathname.includes('/empty/')) return { kind: 'calendar#events' }
    if (page === 'events2')
      return {
        items: [
          { id: 'daily', summary: 'Outdoor', start: { date: '2026-11-01' }, end: { date: '2026-11-02' } },
        ],
      }
    return {
      items: [
        {
          id: 'a',
          summary: 'Activity',
          start: { dateTime: '2026-11-01T06:00:00-06:00' },
          end: { dateTime: '2026-11-01T07:00:00-06:00' },
        },
        { status: 'cancelled' },
      ],
      nextPageToken: url.pathname.includes('/shared/') ? undefined : 'events2',
    }
  })
  const first = await read()
  const second = await read(first.next, { now: at + 50 * 86400_000 })
  const third = await read(second.next)
  const fourth = await read(third.next)
  assert.equal(fourth.next, '')
  assert.deepEqual(third.items, [])
  assert.equal(first.items[0].calendar, 'Main')
  assert.equal(fourth.items[0].calendar, 'Other')
  assert.equal(first.items[0].at, at)
  assert.equal(first.items[0].end, at + 3600_000)
  assert.notEqual(first.items[0].id, fourth.items[0].id)
  assert.equal(second.items[0].at, new Date(2026, 10, 1).getTime())
  assert.equal(second.items[0].end, new Date(2026, 10, 2).getTime())
  assert.equal(second.items[0].allDay, true)
  assert.equal(requests.length, 6)
  assert.equal(requests[0].url.searchParams.get('showHidden'), 'true')
  assert.match(requests[1].url.pathname, /organizer%40example\.invalid/)
  for (const { url } of requests.filter((r) => r.url.pathname.endsWith('/events'))) {
    assert.equal(url.searchParams.get('singleEvents'), 'true')
    assert.equal(url.searchParams.get('timeMin'), requests[1].url.searchParams.get('timeMin'))
    assert.ok(Date.parse(url.searchParams.get('timeMin')) < at - 730 * 86400_000)
    assert.ok(Date.parse(url.searchParams.get('timeMax')) > at + 730 * 86400_000)
  }
  verify()
})

test('Graph calendarView expands recurrences across calendars and keeps Exchange all-day dates local', async () => {
  const { read, requests, verify } = fixture('microsoft', 'calendar', (url) => {
    if (url.pathname.endsWith('/calendars'))
      return {
        value: [
          { id: 'a', name: 'A' },
          { id: 'b', name: 'B' },
        ],
      }
    const latest = url.searchParams.get('$skip') || url.pathname.includes('/b/')
    return latest
      ? {
          value: [
            {
              id: 'all-day',
              isAllDay: true,
              originalStartTimeZone: 'New Zealand Standard Time',
              start: { dateTime: '2026-10-31T11:00:00.0000000' },
              end: { dateTime: '2026-11-01T11:00:00.0000000' },
            },
          ],
        }
      : {
          value: [
            { id: 'skip', isCancelled: true },
            {
              id: 'timed',
              start: { dateTime: '2026-11-01T12:00:00.0000000' },
              end: { dateTime: '2026-11-01T13:00:00.0000000' },
              location: { displayName: 'Studio' },
            },
          ],
          '@odata.nextLink': graph + '/calendars/a/calendarview?$skip=1',
        }
  })
  const first = await read()
  const second = await read(first.next)
  const third = await read(second.next)
  assert.equal(first.items.length, 1)
  assert.equal(first.items[0].at, at)
  assert.equal(first.items[0].location, 'Studio')
  assert.equal(second.items[0].at, new Date(2026, 10, 1).getTime())
  assert.equal(second.items[0].end, new Date(2026, 10, 2).getTime())
  assert.equal(third.items[0].calendar, 'B')
  assert.equal(third.next, '')
  assert.equal(requests.length, 4)
  for (const { options } of requests) assert.match(options.headers.Prefer, /timezone="UTC"/)
  verify()
})

test('Drive reads metadata only and continues through an empty page without accepting an incomplete search', async () => {
  const { read, requests, verify } = fixture('google', 'drive', (url) =>
    url.searchParams.has('pageToken')
      ? {
          files: [
            {
              id: 'f1',
              name: '旅行',
              modifiedTime: '2026-11-01T12:00:00Z',
              webViewLink: 'https://invalid.example',
              description: 'private',
            },
          ],
        }
      : { files: [], nextPageToken: 'drive-next' },
  )
  const first = await read()
  const last = await read(first.next)
  assert.deepEqual(first.items, [])
  assert.equal(last.items[0].title, '旅行')
  assert.equal(last.items[0].at, at)
  assert.equal(last.next, '')
  assert.deepEqual(Object.keys(last.items[0]).sort(), ['at', 'folder', 'id', 'title'])
  assert.match(requests[0].url.searchParams.get('q'), /trashed = false/)
  assert.equal(requests[1].url.searchParams.get('pageToken'), 'drive-next')
  verify()
  await assert.rejects(fixture('google', 'drive', () => ({ files: [], incompleteSearch: true })).read(), {
    code: 'unavailable',
  })
})

test('OneDrive root delta pages include nested files, exclude tombstones, folders and download URLs and ignore final deltaLink', async () => {
  const { read, requests, verify } = fixture('microsoft', 'drive', (url) => {
    if (url.pathname.endsWith('/delta'))
      return {
        value: [{ root: {} }, { deleted: {} }, { folder: {} }, { remoteItem: { folder: {} } }],
        '@odata.nextLink': "https://graph.microsoft.com/v1.0/drives/d1/root/delta(token='abc%2B124%2F1')",
      }
    return {
      value: [
        {
          id: 'file',
          name: 'notes',
          parentReference: { path: '/drive/root:/season' },
          lastModifiedDateTime: '2026-11-01T12:00:00Z',
          '@microsoft.graph.downloadUrl': 'https://invalid.example',
        },
      ],
      '@odata.deltaLink': 'https://invalid.example',
    }
  })
  const first = await read()
  const second = await read(first.next)
  assert.equal(first.items.length, 0)
  assert.equal(second.items[0].title, 'notes')
  assert.equal(second.items[0].folder, '/season')
  assert.equal(second.items[0].at, at)
  assert.equal(second.next, '')
  assert.equal(requests.length, 2)
  assert.equal(requests[1].url.href, graph + "/drive/root/delta(token='abc%2B124%2F1')")
  verify()
})

test('reject off-origin continuations, wrong resources, whole-page repeats, invalid cursors and malformed responses', async () => {
  for (const next of [
    'https://invalid.example/v1.0/me/drive/root/delta?token=x',
    graph + '/messages?$skip=1',
    graph + '/drive/root/delta?access_token=' + token,
    graph.replace('https://', 'https://user@') + '/drive/root/delta?token=x',
  ]) {
    const { read, requests } = fixture('microsoft', 'drive', () => ({ value: [], '@odata.nextLink': next }))
    await assert.rejects(read(), { code: 'unavailable' })
    assert.equal(requests.length, 1)
  }
  const { read, requests } = fixture('google', 'drive', () => ({ files: [], nextPageToken: 'n' }))
  await assert.rejects(read('bogus'), { code: 'invalid_input' })
  assert.equal(requests.length, 0)
  const { next } = await read()
  await assert.rejects(read(next), { code: 'unavailable' })
  await assert.rejects(read(next, { service: 'mail' }), { code: 'invalid_input' })
  assert.equal(requests.length, 2)
  await assert.rejects(fixture('google', 'mail', () => ({})).read(), { code: 'unavailable' })
  await assert.rejects(fixture('microsoft', 'drive', () => ({ value: [{ id: 'f' }] })).read(), {
    code: 'unavailable',
  })
})

test('provider errors carry only safe failure codes and never echo provider details or credentials', async () => {
  for (const [status, code] of [
    [401, 'expired'],
    [403, 'denied'],
    [429, 'rate_limited'],
    [503, 'unavailable'],
  ]) {
    const { read } = fixture('google', 'drive', () =>
      Response.json({ error: { message: 'private ' + token } }, { status }),
    )
    await assert.rejects(
      read(),
      (error) => error.code === code && error.message === code && !JSON.stringify(error).includes(token),
    )
  }
  const quota = fixture('google', 'drive', () =>
    Response.json({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }, { status: 403 }),
  )
  await assert.rejects(quota.read(), { code: 'rate_limited', status: 429 })
  const cancelled = fixture('google', 'drive', () => new Response(null, { status: 410 }))
  const { next } = await fixture('google', 'drive', () => ({ files: [], nextPageToken: 'x' })).read()
  await assert.rejects(cancelled.read(next), { code: 'invalid_input' })
})

test('cancellation aborts a whole Gmail batch, never starts more reads and never returns a partial page', async () => {
  const controller = new AbortController()
  const { read, requests } = fixture('google', 'mail', async (url, { signal }) => {
    if (url.pathname.endsWith('/messages'))
      return { messages: Array.from({ length: 12 }, (_, i) => ({ id: String(i) })) }
    await new Promise((_, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    )
  })
  const pending = read('', { signal: controller.signal })
  await new Promise((resolve) => setImmediate(resolve))
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(requests.length, 5)
  assert.ok(requests.every((r) => r.options.signal.aborted))
})

test('Gmail decodes RFC 2047 subjects and senders while preserving inert body text and fallback dates', async () => {
  const { read } = fixture('google', 'mail', (url) =>
    url.pathname.endsWith('messages')
      ? { messages: [{ id: 'one' }] }
      : {
          id: 'one',
          internalDate: 'not-a-number',
          payload: {
            mimeType: 'text/html',
            headers: [
              { name: 'Date', value: 'Sun, 01 Nov 2026 12:00:00 GMT' },
              { name: 'From', value: '=?iso-8859-1?Q?Ren=E9_Dupont?= <alias@example.invalid>' },
              {
                name: 'Subject',
                value: '=?UTF-8?B?' + Buffer.from('東京').toString('base64') + '?= =?UTF-8?Q?_Itinerary?=',
              },
            ],
            body: { data: encode('<script>if(x<y)doSomething()</script><p>See you there.</p>') },
          },
        },
  )
  const {
    items: [mail],
  } = await read()
  assert.equal(mail.title, '東京 Itinerary')
  assert.equal(mail.from, 'René Dupont <alias@example.invalid>')
  assert.equal(mail.at, at)
  assert.equal(mail.text, 'See you there.')
})

test('deleting a calendar during pagination requests fresh discovery instead of silently deleting a partial collection', async () => {
  const { read } = fixture('google', 'calendar', (url) => {
    if (url.pathname.endsWith('/calendarList')) return { items: [{ id: 'calendar' }] }
    if (!url.searchParams.has('pageToken')) return { items: [], nextPageToken: 'continuation' }
    return new Response(null, { status: 404 })
  })
  const { next } = await read()
  await assert.rejects(read(next), { code: 'invalid_input' })
})

test('an oversized Outlook page can use body previews without losing full text on later pages', async () => {
  const { read, requests, verify } = fixture('microsoft', 'mail', (url) => {
    if (url.pathname.includes('/mailFolders/')) return { id: url.pathname.split('/').pop() }
    const second = url.searchParams.get('$skip') === '1'
    const body = url.searchParams.get('$select')?.includes(',body,')
    if (!second && body) return new Response('oversize', { headers: { 'Content-Length': '20000000' } })
    const next = new URL(url)
    next.searchParams.set('$skip', '1')
    return {
      value: [
        {
          id: second ? 'b' : 'a',
          bodyPreview: 'Preview',
          body: body ? { content: 'Full text', contentType: 'text' } : undefined,
          receivedDateTime: '2026-01-02T00:00:00Z',
        },
      ],
      '@odata.nextLink': second ? undefined : next.href,
    }
  })
  const first = await read()
  const last = await read(first.next)
  assert.equal(first.items[0].text, 'Preview')
  assert.equal(last.items[0].text, 'Full text')
  assert.equal(requests.length, 10)
  verify()
})
