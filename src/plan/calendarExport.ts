import type { HQEvent } from '../types'
import { monday } from './calendarMath'
import {
  DAY,
  MAX_DURATION,
  eventInterval,
  minutes,
  timeOf,
  validDate,
  validTime,
  type CalendarView,
} from './logic'

export type DateRange = { start: string; end: string }
export type ExportOptions = { includeLocations: boolean; includeNotes: boolean }

const lineBreak = '\r\n'
const encoder = new TextEncoder()

/** Calendar arithmetic is independent of a device's offset, including at DST transitions. */
function shiftDay(date: string, count: number): string {
  const result = new Date(date + 'T00:00:00Z')
  result.setUTCDate(result.getUTCDate() + count)
  return result.toISOString().slice(0, 10)
}

export function exportRange(view: CalendarView, selected: string): DateRange {
  if (view === 'day') return { start: selected, end: selected }
  if (view === 'month') {
    const start = selected.slice(0, 7) + '-01'
    const last = new Date(start + 'T00:00:00Z')
    last.setUTCMonth(last.getUTCMonth() + 1, 0)
    return { start, end: last.toISOString().slice(0, 10) }
  }
  const start = view === 'week' ? monday(selected) : selected
  return { start, end: shiftDay(start, 6) }
}

export function eventsInRange(events: readonly HQEvent[], range: DateRange): HQEvent[] {
  // Include the entire source event once, not separate clipped segments from the grid.
  return events.filter((event) => event.date <= range.end && eventInterval(event, range.start).end > 0)
}

export function calendarFileName(range: DateRange): string {
  return 'Headquarters-' + range.start + (range.start === range.end ? '' : '_to_' + range.end) + '.ics'
}

// RFC 5545 §3.3.11. Escape user text only, never use it in parameters, field names or filenames.
function escapeText(value: string): string {
  return value
    .replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    .replace(/[\ud800-\udfff]/gu, '\ufffd')
    .replace(/[\\;,]/g, '\\$&')
    .replace(/\n/g, '\\n')
}

/** Count UTF-8 octets including the continuation space, without splitting a code point. */
function fold(line: string): string {
  if (line.length <= 25) return line
  let bytes = 0
  let from = 0
  let index = 0
  let result = ''
  for (const symbol of line) {
    const code = symbol.codePointAt(0)!
    const width = code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4
    if (bytes + width > 75) {
      result += line.slice(from, index) + lineBreak + ' '
      from = index
      bytes = 1
    }
    bytes += width
    index += symbol.length
  }
  return result + line.slice(from)
}

// Source UIDs can contain email addresses, provider-specific identifiers or recurring
// instance metadata. Keep only our own opaque format on reimport, including the
// importer's occurrence suffix. Other events get an opaque ID stable across edits.
async function identifier(event: HQEvent) {
  const restored = /^(hq-[0-9a-f]{40}@headquarters\.invalid)\|once$/.exec(event.uid || '')
  if (restored) return restored[1]
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode('Headquarters/Calendar/v1/' + event.id))
  const token = Array.from(new Uint8Array(hash, 0, 20), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return 'hq-' + token + '@headquarters.invalid'
}

function dates(event: HQEvent) {
  const { date, time, allDay, duration } = event
  if (
    !validDate(date) ||
    !Number.isInteger(duration) ||
    duration < 1 ||
    duration > MAX_DURATION ||
    (allDay ? duration % DAY !== 0 : !validTime(time))
  ) {
    throw new RangeError('Invalid event interval')
  }
  const endMinutes = duration + (allDay ? 0 : minutes(time))
  const endDate = shiftDay(date, Math.floor(endMinutes / DAY))
  if (!validDate(endDate)) throw new RangeError('Invalid event end date')
  const start = date.replaceAll('-', '')
  const end = endDate.replaceAll('-', '')
  // DATE ends are exclusive. Floating date-times match the workspace's local clock
  // semantics without silently reinterpreting meeting times as UTC instants.
  if (allDay) return ['DTSTART;VALUE=DATE:' + start, 'DTEND;VALUE=DATE:' + end]
  return [
    'DTSTART:' + start + 'T' + time.replace(':', '') + '00',
    'DTEND:' + end + 'T' + timeOf(endMinutes).replace(':', '') + '00',
  ]
}

export async function calendarExport(
  events: readonly HQEvent[],
  options: ExportOptions,
  now = new Date(),
): Promise<string> {
  if (!events.length) throw new RangeError('No events to export')
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '') + 'Z'
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Headquarters//Calendar//EN',
    'CALSCALE:GREGORIAN',
  ]
  const used = new Set<string>()
  // Bound the number of pending asynchronous digest jobs on large calendars.
  for (let index = 0; index < events.length; index += 128) {
    const batch = events.slice(index, index + 128)
    const ids = await Promise.all(batch.map(identifier))
    for (const [offset, event] of batch.entries()) {
      let id = ids[offset]
      if (used.has(id)) id = await identifier({ ...event, uid: undefined })
      if (used.has(id)) throw new RangeError('Duplicate event identifier')
      used.add(id)
      lines.push(
        'BEGIN:VEVENT',
        'UID:' + id,
        'DTSTAMP:' + stamp,
        ...dates(event),
        fold('SUMMARY:' + escapeText(event.title)),
      )
      if (options.includeLocations && event.location)
        lines.push(fold('LOCATION:' + escapeText(event.location)))
      if (options.includeNotes && event.notes) lines.push(fold('DESCRIPTION:' + escapeText(event.notes)))
      lines.push('END:VEVENT')
    }
  }
  lines.push('END:VCALENDAR', '')
  return lines.join(lineBreak)
}
