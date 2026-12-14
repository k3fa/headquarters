import ICAL from 'ical.js'
import { dateKey } from './utils'
import { daysBetween } from './plan/logic'
import { missingStart } from './calendarTime'

function values(component: ICAL.Component, name: string) {
  return component.getAllProperties(name).flatMap((p) => p.getValues())
}

export function cancelled(source: ICAL.Event) {
  return String(source.component.getFirstPropertyValue('status')).toUpperCase() === 'CANCELLED'
}

// Expand the recurrence set in source time. COUNT applies to valid generated
// starts, before EXDATE. A moved instance retains the original start as its ID.
export function expandSeries(event: ICAL.Event, exceptions: ICAL.Event[], today: string) {
  const rules = event.component.getAllProperties('rrule').map((p) => p.getFirstValue())
  if (
    rules.some(
      (rule) => !(rule instanceof ICAL.Recur) || ['SECONDLY', 'MINUTELY', 'HOURLY'].includes(rule.freq),
    )
  ) {
    return { occurrences: [], skipped: 1 }
  }
  const daysFromToday = (time: ICAL.Time) => daysBetween(today, dateKey(time.toJSDate()))
  // Older exports sometimes leave the time zone off an exception. Match
  // those values on the series clock. Explicit zones always identify instants.
  function inSeries(time: ICAL.Time) {
    if (time.isDate || time.zone !== ICAL.Timezone.localTimezone) return time
    const copy = time.clone()
    copy.zone = event.startDate.zone
    return copy
  }
  const overrides = new Map<number, ICAL.Event>()
  let hasRanges = false
  let horizon = 180
  for (const change of exceptions) {
    const original = inSeries(change.recurrenceId)
    overrides.set(+original.toJSDate(), change)
    hasRanges ||= change.modifiesFuture()
    // A later instance can move back inside the visible window.
    if (change.startDate && daysFromToday(change.startDate) <= 180) {
      const extra = change.modifiesFuture() ? 180 - daysFromToday(change.startDate) : 0
      horizon = Math.max(horizon, daysFromToday(original) + extra)
    }
  }
  const excluded = new Set<number>()
  const excludedDays = new Set<string>()
  for (const time of values(event.component, 'exdate')) {
    if (!(time instanceof ICAL.Time)) continue
    if (time.isDate) excludedDays.add(time.toString())
    else excluded.add(+inSeries(time).toJSDate())
  }
  // Floating times represent the viewer's clock. toJSDate resolves them
  // in that zone, whereas ical.js toUnixTime treats them as offset zero.
  const candidates = new Map<number, { time: ICAL.Time; key: string }>()
  const keys = new Set<string>()
  let skipped = 0
  function include(time: ICAL.Time) {
    const instant = +time.toJSDate()
    if (candidates.has(instant)) return
    if (!overrides.has(instant) && !hasRanges && daysFromToday(time) < -14) return
    // A separate RDATE can have the same clock reading in another zone.
    // Keep the rule's stable key and disambiguate the extra occurrence.
    const wall = time.toString()
    const key = keys.has(wall) ? new Date(instant).toISOString().slice(0, 19) + 'Z' : wall
    keys.add(key)
    candidates.set(instant, { time: time.clone(), key })
  }
  if (!rules.length) include(event.startDate)
  let budget = 10000
  for (const value of rules) {
    if (!(value instanceof ICAL.Recur)) continue
    const rule = value.clone()
    if (rule.until) rule.until = inSeries(rule.until)
    const count = rule.count ?? Infinity
    rule.count = null
    const cursor = rule.iterator(event.startDate)
    for (let valid = 0; valid < count && budget > 0; budget--) {
      const time = cursor.next()
      if (!time || daysFromToday(time) > horizon) break
      if (missingStart(time) && time.toString() !== event.startDate.toString()) {
        if (daysFromToday(time) >= -14) skipped++
        continue
      }
      valid++
      include(time)
    }
  }
  // Prefer the rule's local occurrence key when RDATE repeats the same instant.
  const periods = new Map<number, ICAL.Period>()
  for (const value of values(event.component, 'rdate')) {
    if (value instanceof ICAL.Time) include(inSeries(value))
    else if (value instanceof ICAL.Period) {
      const start = inSeries(value.start)
      if (value.end) value.end = inSeries(value.end)
      periods.set(+start.toJSDate(), value)
      include(start)
    } else skipped++
  }
  const occurrences: { source: ICAL.Event; start: ICAL.Time; key: string; period?: ICAL.Period }[] = []
  let range: { source: ICAL.Event; original: ICAL.Time } | undefined
  for (const [instant, { time, key }] of [...candidates].sort(([a], [b]) => a - b)) {
    try {
      const override = overrides.get(instant)
      if (override?.modifiesFuture()) range = { source: override, original: time }
      if (excluded.has(instant) || excludedDays.has(time.toString().slice(0, 10))) continue
      const source = override ?? range?.source ?? event
      let start = source === event ? time : source.startDate
      if (!override && range && start) {
        // Advance the new start by the civil distance between original
        // occurrences. RECURRENCE-ID may have been supplied in UTC.
        start = start.clone()
        start.addDuration(time.subtractDate(range.original))
      }
      const day = daysFromToday(start ?? time)
      if (day < -14 || day > 180) continue
      if (cancelled(source) || !start) {
        skipped++
        continue
      }
      occurrences.push({
        source,
        start,
        key,
        period: source === event ? periods.get(instant) : undefined,
      })
    } catch {
      // A broken detached occurrence must not terminate a valid series.
      skipped++
    }
  }
  return { occurrences, skipped }
}
