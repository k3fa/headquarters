import { textSlice } from './textSlice'
import ICAL from 'ical.js'
import { dateKey, pad, uid } from './utils'
import { DAY, daysBetween, minutes, MAX_DURATION } from './plan/logic'
import type { HQEvent } from './types'
import { calendarZones, endOf } from './calendarTime'
import { cancelled, expandSeries } from './calendarRecurrence'

// Older imports may have clipped an opaque UID inside a surrogate pair.
// Use TextEncoder's replacement for those halves to keep the same linked-file
// digest and let duplicate checks recognize previously imported occurrences.
function calendarUid(value: string) {
  return value.replace(/[\ud800-\udfff]/gu, '\ufffd')
}

function stamp(date: Date) {
  return pad(date.getHours()) + ':' + pad(date.getMinutes())
}
export function calendarImport(text: string, now = new Date()) {
  const parsed = new ICAL.Component(ICAL.parse(text.replace(/^\uFEFF/, '').trim()))
  if (parsed.name !== 'vcalendar') throw new Error('Choose an iCalendar file.')
  const items = parsed.getAllSubcomponents('vevent')
  const events: HQEvent[] = []
  let skipped = 0,
    recurring = false,
    truncated = false
  const bindZones = calendarZones()
  const exceptions = new Map<string, ICAL.Event[]>()
  for (const item of items) {
    if (!item.hasProperty('recurrence-id')) continue
    try {
      skipped += bindZones(item)
      const change = new ICAL.Event(item, { exceptions: [] })
      if (!change.uid || !change.recurrenceId) throw new Error('Missing occurrence ID')
      const group = exceptions.get(change.uid) ?? []
      group.push(change)
      exceptions.set(change.uid, group)
    } catch {
      skipped++
    }
  }
  for (const item of items) {
    if (item.hasProperty('recurrence-id')) continue
    if (events.length >= 500) {
      truncated = true
      break
    }
    try {
      skipped += bindZones(item)
      const changes = exceptions.get(String(item.getFirstPropertyValue('uid') ?? '')) ?? []
      const event = new ICAL.Event(item, { exceptions: [] })
      if (cancelled(event) || !event.startDate) {
        skipped++
        continue
      }
      const add = (source: ICAL.Event, start: ICAL.Time, key: string, period?: ICAL.Period) => {
        const from = start.toJSDate()
        const to = endOf(source, start, period)
        const date = dateKey(from)
        const wall = DAY * daysBetween(date, dateKey(to)) + minutes(stamp(to)) - minutes(stamp(from))
        const duration = start.isDate
          ? DAY * (daysBetween(date, dateKey(to)) || 1)
          : wall > 0
            ? wall
            : Math.round((+to - +from) / 60000) || 30
        if (
          !Number.isFinite(+from) ||
          !Number.isFinite(+to) ||
          date.length !== 10 ||
          duration < 1 ||
          duration > MAX_DURATION
        ) {
          skipped++
          return
        }
        events.push({
          id: uid(),
          uid: event.uid ? calendarUid(event.uid.slice(0, 999 - key.length)) + '|' + key : undefined,
          title: textSlice(String(source.summary || ''), 0, 240).trim() || 'Untitled event',
          date,
          time: start.isDate ? '' : stamp(from),
          duration,
          color: 'blue',
          allDay: start.isDate,
          location: textSlice(String(source.location || ''), 0, 500),
          notes: textSlice(String(source.description || ''), 0, 2000),
        })
      }
      if (!event.isRecurring()) {
        add(event, event.startDate, 'once')
      } else {
        recurring = true
        const result = expandSeries(event, changes, dateKey(now))
        skipped += result.skipped
        for (const { source, start, key, period } of result.occurrences) {
          if (events.length >= 500) {
            truncated = true
            break
          }
          try {
            add(source, start, key, period)
          } catch {
            skipped++
          }
        }
      }
    } catch {
      skipped++
    }
  }
  return { events, skipped, recurring, truncated }
}
export function uniqueEvents(existing: HQEvent[], incoming: HQEvent[]) {
  const known = new Set<string>()
  function add(e: HQEvent) {
    const key = JSON.stringify([e.date, e.time, e.title.trim().toLowerCase(), e.duration])
    const identity = e.uid && 'uid:' + calendarUid(e.uid)
    if (known.has(key) || (identity && known.has(identity))) return false
    if (identity) known.add(identity)
    known.add(key)
    return true
  }
  existing.forEach(add)
  return incoming.filter(add)
}
