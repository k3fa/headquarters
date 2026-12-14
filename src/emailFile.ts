import { textSlice } from './textSlice'

export type EmailMessage = { id: string; subject: string; from: string; received: string; text: string }

const unreadable = 'This message couldn’t be read. Paste the text into a new note instead.'
const bodyLimit = 80_000

// MIME framing is ASCII, but individual parts and encoded words can have
// different charsets. Keep a lossless byte string until the charset is known.
function byteString(bytes: Uint8Array) {
  let result = ''
  for (let i = 0; i < bytes.length; i += 8192) result += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return result.replace(/\r\n?/g, '\n')
}

function decode(raw: string, charset = 'utf-8', transfer = '') {
  if (transfer === 'base64') raw = atob(raw)
  else if (transfer === 'quoted-printable') {
    raw = raw
      .replace(/=\n/g, '')
      .replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
  } else if (transfer && !['7bit', '8bit', 'binary'].includes(transfer)) throw new Error()
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return new TextDecoder(charset, { fatal: true }).decode(bytes)
}

function header(value: string, limit: number) {
  // RFC 2047 ignores whitespace separating adjacent encoded words.
  const words = /=\?([^? \t]{1,64})\?([bq])\?([^? \t]{1,4096})\?=/gi
  let offset = 0,
    result = ''
  for (const match of value.matchAll(words)) {
    const gap = value.slice(offset, match.index)
    if (gap.trim()) result += decode(gap)
    const [, charset, encoding, data] = match
    result +=
      encoding.toLowerCase() === 'q'
        ? decode(data.replace(/_/g, ' '), charset, 'quoted-printable')
        : decode(data, charset, 'base64')
    offset = match.index! + match[0].length
  }
  result += decode(value.slice(offset))
  return textSlice(result.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim(), 0, limit)
}

function entity(raw: string) {
  if (raw.startsWith('\n')) return { fields: new Map<string, string>(), body: raw.slice(1) }
  const split = raw.indexOf('\n\n')
  if (split < 1 || split > 100_000) throw new Error()
  const fields = new Map<string, string>()
  for (const line of raw
    .slice(0, split)
    .replace(/\n[ \t]+/g, ' ')
    .split('\n')) {
    const colon = line.indexOf(':')
    if (colon <= 0) throw new Error()
    const name = line.slice(0, colon).toLowerCase()
    if (fields.has(name)) {
      if (name === 'content-type' || name === 'content-disposition') throw new Error()
      continue
    }
    // Only ASCII folding whitespace may be stripped before decoding.
    // A trailing 0xA0 can be the final byte of a UTF-8 character.
    let first = colon + 1,
      last = line.length
    while (first < last && (line[first] === ' ' || line[first] === '\t')) first++
    while (last > first && (line[last - 1] === ' ' || line[last - 1] === '\t')) last--
    fields.set(name, line.slice(first, last))
  }
  return { fields, body: raw.slice(split + 2) }
}

function parts(body: string, boundary: string, budget: { remaining: number }) {
  if (!boundary || boundary.length > 70) throw new Error()
  const data = '\n' + body
  const delimiter = '\n--' + boundary
  const children: string[] = []
  let start = 0
  for (let at = data.indexOf(delimiter); at >= 0; at = data.indexOf(delimiter, at + delimiter.length)) {
    let end = data.indexOf('\n', at + delimiter.length)
    if (end === -1) end = data.length
    const suffix = data.slice(at + delimiter.length, end).trimEnd()
    if (suffix && suffix !== '--') continue
    if (start) children.push(data.slice(start, at))
    if (suffix === '--') return children
    if (--budget.remaining < 0) throw new Error()
    start = end + 1
  }
  throw new Error()
}

type Part = { html: boolean; body: string; charset?: string; transfer?: string }
function messagePart(
  { fields, body }: ReturnType<typeof entity>,
  budget: { remaining: number },
  depth = 0,
): Part | undefined {
  if (depth > 8) throw new Error()
  const type = fields.get('content-type') || 'text/plain'
  const disposition = fields.get('content-disposition') || 'inline'
  const named = /;[ \t]*(?:name|filename)(?:\*\d*)?\*?[ \t]*=/i
  if (
    disposition.split(';', 1)[0].trim().toLowerCase() !== 'inline' ||
    named.test(disposition) ||
    named.test(type)
  )
    return
  const mime = type.split(';', 1)[0].trim().toLowerCase()
  if (['multipart/mixed', 'multipart/alternative', 'multipart/related', 'multipart/signed'].includes(mime)) {
    const value = /;[ \t]*boundary[ \t]*=[ \t]*(?:"([^"]+)"|([^; \t"]+))/i.exec(type)
    if (!value) throw new Error()
    let fallback: Part | undefined
    for (const child of parts(body, value[1] || value[2], budget)) {
      const candidate = messagePart(entity(child), budget, depth + 1)
      if (!candidate) continue
      if (mime !== 'multipart/alternative' || !candidate.html) return candidate
      fallback = candidate
    }
    return fallback
  }
  if ((mime !== 'text/plain' && mime !== 'text/html') || !body.trim()) return
  return {
    body,
    html: mime === 'text/html',
    charset: /;[ \t]*charset[ \t]*=[ \t]*"?([^; \t"]{1,64})/i.exec(type)?.[1],
    transfer: fields.get('content-transfer-encoding')?.toLowerCase(),
  }
}

const entities = new Map(
  Object.entries({
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '–',
    mdash: '—',
    lsquo: '‘',
    rsquo: '’',
    ldquo: '“',
    rdquo: '”',
    hellip: '…',
    bull: '•',
    copy: '©',
    reg: '®',
  }),
)
function unescapeText(value: string) {
  return value.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,10});/gi, (original, code: string) => {
    if (code[0] !== '#') return entities.get(code.toLowerCase()) ?? original
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1))
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ''
  })
}

// Stay entirely in strings. Even detached HTML documents can fetch resources.
function htmlText(html: string) {
  const tags = /<!--|<([!?]|\/?[a-z][a-z0-9:-]*)/gi
  const hidden = new Set([
    'head',
    'script',
    'style',
    'title',
    'template',
    'noscript',
    'svg',
    'iframe',
    'object',
  ])
  const block = new Set(['br', 'hr', 'div', 'p', 'li', 'tr', 'blockquote', 'section', 'article', 'pre'])
  let offset = 0,
    text = '',
    count = 0
  while (offset < html.length) {
    const tag = tags.exec(html)
    text += unescapeText(html.slice(offset, tag?.index).replace(/\s+/g, ' '))
    if (!tag) break
    if (++count > 100_000) throw new Error()
    let end = tags.lastIndex
    if (tag[0] === '<!--') {
      const close = html.indexOf('-->', end)
      if (close === -1) break
      offset = tags.lastIndex = close + 3
      continue
    }
    // Skip attributes, including '>' inside a quoted value.
    let quote = ''
    for (; end < html.length; end++) {
      const ch = html[end]
      if (quote) {
        if (quote === ch) quote = ''
      } else if (ch === '"' || ch === "'") quote = ch
      else if (ch === '>') break
    }
    offset = tags.lastIndex = end + 1
    const name = tag[1].toLowerCase()
    if (hidden.has(name)) {
      const closing = new RegExp('</' + name + '\\s*>', 'ig')
      closing.lastIndex = offset
      if (!closing.exec(html)) break
      offset = tags.lastIndex = closing.lastIndex
    } else if (block.has(name.replace(/^\//, '')) || /^\/?h[1-6]$/.test(name)) text += '\n'
    else if (name === '/td' || name === '/th') text += ' '
  }
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n+/g, '\n')
}

export function emailFile(bytes: ArrayBuffer): EmailMessage {
  if (bytes.byteLength > 4_000_000) throw new Error('Choose an .eml file up to 4 MB.')
  let message: EmailMessage
  try {
    const root = entity(byteString(new Uint8Array(bytes)).replace(/^\xef\xbb\xbf/, ''))
    const fields = root.fields
    if (!['from', 'subject', 'date', 'message-id', 'to'].some((name) => fields.has(name))) throw new Error()
    const part = messagePart(root, { remaining: 100 })
    if (!part) throw new Error()
    const body = decode(part.body, part.charset, part.transfer)
    const text = (part.html ? htmlText(body) : body).replace(/\r\n?/g, '\n').trim()
    if (!text || text.includes('\0')) throw new Error()
    message = {
      id: header((fields.get('message-id') ?? '').replace(/^<|>$/g, ''), 1024),
      subject: header(fields.get('subject') ?? '', 240),
      from: header(fields.get('from') ?? '', 512),
      received: header(fields.get('date') ?? '', 128),
      text,
    }
  } catch {
    throw new Error(unreadable)
  }
  if (message.text.length > bodyLimit)
    throw new Error('This message exceeds 80,000 characters. Paste a shorter excerpt into a new note.')
  return message
}
