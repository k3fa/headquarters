import { z } from 'zod'
import { macBridge, nativeRequest } from './desktop'
import { uniqueEvents } from './calendarImport'
import type { EmailMessage } from './emailFile'
import { DAY, MAX_DURATION, validDate, validTime } from './plan/logic'
import { uid } from './utils'
import type { Data, Note, HQEvent } from './types'

export function nativeImportAvailable() {
  return typeof macBridge()?.postMessage === 'function'
}
export function importRoute(kind: 'calendar' | 'mail') {
  return nativeImportAvailable() ? 'mac-' + kind : kind === 'calendar' ? 'ics' : 'eml'
}

// Treat the WebKit reply as external input. Do not retain native objects,
// raw Mail identifiers, or fields unrelated to the requested selection.
const key = z.string().regex(/^[a-f0-9]{64}$/i)
const list = z.object({
  calendars: z.array(z.object({ id: key, title: z.string().max(200), source: z.string().max(200) })).max(200),
  truncated: z.boolean().optional(),
})
const eventBatch = z.object({
  events: z
    .array(
      z
        .object({
          id: key,
          title: z.string().max(500),
          date: z.string().refine(validDate),
          time: z.string(),
          duration: z.number().int().min(1).max(MAX_DURATION),
          allDay: z.boolean(),
          location: z.string().max(500),
        })
        .refine((e) => (e.allDay ? e.time === '' && !(e.duration % DAY) : validTime(e.time))),
    )
    .max(200),
  truncated: z.boolean(),
  skipped: z.number().int().min(0).optional(),
})
const mailBatch = z.object({
  messages: z
    .array(
      z.object({
        id: z.string().max(1024),
        subject: z.string().max(240),
        from: z.string().max(512),
        received: z.string().max(128),
        text: z.string().max(20000),
        shortened: z.boolean().optional(),
      }),
    )
    .max(25),
  truncated: z.boolean(),
})
export type Calendars = z.infer<typeof list>
export type MailItem = {
  kind: 'mail'
  note: Note
  sender: string
  received: string
  excerpt: string
  shortened: boolean
}
export type PreviewItem = MailItem | { kind: 'calendar'; event: HQEvent }
export type Preview = { items: PreviewItem[]; truncated: boolean; skipped: number }

export async function messageNote(message: EmailMessage, source = 'Email'): Promise<Note> {
  const { subject, from, received, text } = message
  const id = message.id.trim().replace(/^<([^<>]+)>$/, '$1')
  const key = id ? 'id/' + id : JSON.stringify([subject, from, received, text])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  const hash = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
  const header = [from && 'From: ' + from, received && 'Date: ' + received].filter(Boolean).join('\n')
  return {
    id: 'mail.' + hash,
    title: subject.trim() || '(No subject)',
    text: [header, text.trim()].filter(Boolean).join('\n\n'),
    source,
    updated: new Date().toISOString(),
  }
}
export async function calendars() {
  return list.parse(await nativeRequest({ action: 'calendars' }))
}
export async function calendarPreview(calendarId: string): Promise<Preview> {
  const { events, truncated, skipped } = eventBatch.parse(
    await nativeRequest({ action: 'events', calendarId }),
  )
  return {
    items: events.map(({ id, ...fields }) => ({
      kind: 'calendar',
      event: {
        ...fields,
        id: uid(),
        uid: 'eventkit.' + id,
        title: fields.title.trim() || 'Untitled event',
        notes: '',
        color: 'blue',
      },
    })),
    truncated,
    skipped: skipped ?? 0,
  }
}
export async function mailPreview(): Promise<Preview> {
  const { messages, truncated } = mailBatch.parse(await nativeRequest({ action: 'mail' }))
  const items = await Promise.all(
    messages.map(async (m): Promise<MailItem> => ({
      kind: 'mail',
      note: await messageNote(m, 'Apple Mail'),
      sender: m.from,
      received: m.received,
      excerpt: m.text.trim(),
      shortened: !!m.shortened,
    })),
  )
  return { items, truncated, skipped: 0 }
}
export function itemID(item: PreviewItem) {
  return item.kind === 'mail' ? item.note.id : item.event.id
}
export function newItems(data: Data, items: PreviewItem[]) {
  const events = uniqueEvents(
    data.events,
    items.flatMap((item) => (item.kind === 'calendar' ? [item.event] : [])),
  )
  const wanted = new Set(events)
  const existing = new Set(data.notes.map((n) => n.id))
  return items.filter((item) => {
    if (item.kind === 'calendar') return wanted.has(item.event)
    if (existing.has(item.note.id)) return false
    existing.add(item.note.id)
    return true
  })
}

export function applySelection(draft: Data, items: PreviewItem[]) {
  if (!items.length || newItems(draft, items).length !== items.length) return false
  draft.events.push(...items.flatMap((i) => (i.kind === 'calendar' ? [i.event] : [])))
  draft.notes.unshift(...items.flatMap((i) => (i.kind === 'mail' ? [i.note] : [])))
  return true
}
