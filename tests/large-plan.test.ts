import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { HQEvent } from '../src/types'
import { DAY, MAX_DURATION, eventsForDates, eventsOn, timeOf } from '../src/plan/logic'
import { monthGrid } from '../src/plan/calendarMath'

const fixture: HQEvent = {
  id: 'event',
  date: '2026-03-08',
  time: '09:00',
  duration: 60,
  title: 'Vårmöte',
  location: '',
  notes: '',
  color: 'blue',
}

test('range grouping agrees with the day view across year boundaries, DST days and long events', () => {
  for (const date of ['2026-01-01', '2026-03-08', '2026-11-01', '2028-02-29']) {
    const dates = monthGrid(date)
    const first = Date.parse(dates[0] + 'T00:00:00Z')
    const events = Array.from({ length: 500 }, (_, index) => ({
      ...fixture,
      id: 'event-' + index,
      date: new Date(first + ((index % 65) - 10) * 86400000).toISOString().slice(0, 10),
      allDay: index % 7 === 0,
      time: index % 7 === 0 ? '' : timeOf(index * 73),
      duration: index % 7 === 0 ? 2 * DAY : [5, DAY, MAX_DURATION, 45, 1][index % 5],
    }))
    const rows = eventsForDates(events, dates)
    assert.deepEqual(
      rows.map((day) => day.date),
      dates,
    )
    for (const row of rows) {
      assert.deepEqual(row.events, eventsOn(events, row.date))
    }
  }
})

test('midnight, tied appointments and skipped civil dates retain the original day order', () => {
  const prior = { ...fixture, id: 'earlier', date: '2026-03-07', time: '23:59' }
  const timed = { ...fixture, id: 'first' }
  const allDay = { ...fixture, id: 'all', allDay: true, time: '', duration: DAY }
  const events = [timed, { ...prior, id: 'midnight', duration: 1 }, prior, fixture, allDay]
  const days = eventsForDates(events, [fixture.date, '2026-03-09'])
  assert.deepEqual(days[0].events, [allDay, prior, timed, fixture])
  assert.deepEqual(days[1].events, [])
  for (const dates of [[], [fixture.date], ['2026-03-06', fixture.date, fixture.date, '2026-03-09']]) {
    assert.deepEqual(
      eventsForDates(events, dates),
      dates.map((date) => ({ date, events: eventsOn(events, date) })),
    )
  }
})
