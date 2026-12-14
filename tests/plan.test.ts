import assert from 'node:assert/strict'
import { test } from 'node:test'
import ICAL from 'ical.js'
import { calendarImport, uniqueEvents } from '../src/calendarImport'
import { calendarExport, calendarFileName, eventsInRange, exportRange } from '../src/plan/calendarExport'
import type { HQEvent } from '../src/types'
import { monday, monthGrid, partitionIntervals, shiftMonth } from '../src/plan/calendarMath'
import {
  calendarRoute,
  DAY,
  endFields,
  eventDuration,
  eventInterval,
  eventsOn,
  groupedTasks,
  isOverdue,
  minutes,
  priorities,
  timeOf,
  validDate,
  validTime,
} from '../src/plan/logic'
import { removeTask } from '../src/plan/taskLinks'
import { sample } from '../src/sample'

test('adjacent appointments reuse columns, even within a longer appointment', () => {
  const inputs = [
    { start: 60, end: 80 },
    { start: 90, end: 100 },
    { start: 60, end: 90 },
    { start: 80, end: 90 },
  ]
  const result = partitionIntervals(inputs)
  assert.deepEqual(
    result.map((p) => [p.item, p.column, p.columns]),
    [
      [inputs[2], 0, 2],
      [inputs[0], 1, 2],
      [inputs[3], 1, 2],
      [inputs[1], 0, 1],
    ],
  )
})

test('indirectly overlapping appointments use the group’s peak simultaneous count', () => {
  const result = partitionIntervals([
    { start: 0, end: 10 },
    { start: 5, end: 15 },
    { start: 10, end: 14 },
    { start: 11, end: 18 },
    { start: 17, end: 20 },
    { start: 21, end: 21 },
  ])
  assert.deepEqual(
    result.map((p) => p.column),
    [0, 1, 0, 2, 0],
  )
  assert.ok(result.every((p) => p.columns === 3))
  assert.deepEqual(partitionIntervals([]), [])
})

test('calendar week starts Monday and the entire current month fits the grid', () => {
  assert.equal(monday('2026-01-01'), '2025-12-29')
  assert.equal(monday('2026-01-04'), '2025-12-29')
  assert.equal(monday('2026-01-05'), '2026-01-05')
  const leap = monthGrid('2024-02-26')
  assert.equal(leap[0], '2024-01-29')
  assert.equal(leap.at(-1), '2024-03-03')
  assert.ok(leap.includes('2024-02-29'))
  assert.equal(monthGrid('2021-02-01').length, 28)
  assert.equal(monthGrid('2026-03-29').length, 42)
  assert.equal(shiftMonth('2024-01-31', 1), '2024-02-29')
  assert.equal(shiftMonth('2023-03-31', -1), '2023-02-28')
  assert.equal(shiftMonth('2024-12-29', 1), '2025-01-29')
})

test('today keeps high priority work first, leaves room for completions and excludes waiting', () => {
  const date = '2026-12-14'
  const { tasks } = sample(new Date(date + 'T12:00:00'))
  const ids = priorities(tasks, date).map((t) => t.id)
  assert.deepEqual(ids, ['brief', 'concepts', 'dentist', 'weekly'])
  const groups = groupedTasks(tasks, date)
  assert.deepEqual(
    groups.next.map((t) => t.id),
    ['invite', 'books'],
  )
  assert.equal(groups.today[0].id, 'copy')
  assert.ok(isOverdue(groups.today[0], date))
  assert.equal(groups.waiting[0].id, 'photos')
  assert.equal(groups.done[0].id, 'weekly')
  assert.ok(!isOverdue({ ...groups.today[0], status: 'Done' }, date))
  assert.equal(Object.values(groups).flat().length, tasks.length)
  assert.equal(
    priorities(
      tasks.filter((t) => t.id !== 'dentist'),
      date,
    )[2].id,
    'copy',
  )
})

test('next seven dates are inclusive and unscheduled tasks stay in Later', () => {
  const task = sample().tasks[0]
  const tasks = ['2027-01-01', '', '2027-01-03', '2027-01-02'].map((date) => ({ ...task, id: date, date }))
  const groups = groupedTasks(tasks, '2026-12-26')
  assert.deepEqual(
    groups.next.map((t) => t.date),
    ['2027-01-01', '2027-01-02'],
  )
  assert.deepEqual(
    groups.later.map((t) => t.date),
    ['2027-01-03', ''],
  )
})

test('overlap is half-open at local midnight and includes a preceding overnight event', () => {
  const event = sample().events[0]
  const late = { ...event, date: '2026-03-07', time: '23:30', duration: 45 }
  const midnight = { ...late, duration: 30 }
  const allDay = { ...late, allDay: true, time: '', duration: DAY * 2 }
  const early = { ...event, date: '2026-03-08', time: '00:05' }
  const events = [late, midnight, early, allDay]
  assert.deepEqual(eventsOn(events, '2026-03-08'), [allDay, late, early])
  assert.deepEqual(eventInterval(late, '2026-03-08'), { start: -30, end: 15 })
  assert.deepEqual(eventsOn(events, '2026-03-09'), [])
})

test('event editing round-trips calendar days, midnight and daylight saving boundaries', () => {
  assert.deepEqual(endFields('2026-03-07', '', DAY * 2, true), { endDate: '2026-03-08', endTime: '' })
  assert.equal(eventDuration('2026-03-07', '', '2026-03-08', '', true), DAY * 2)
  const date = '2026-11-01'
  assert.equal(eventDuration(date, '00:30', date, '03:30', false), 180)
  assert.equal(eventDuration(date, '11:00', date, '10:30', false), -30)
  assert.deepEqual(endFields('2026-12-31', '23:30', 30, false), { endDate: '2027-01-01', endTime: '00:00' })
  assert.equal(timeOf(minutes('23:59') + 2), '00:01')
  assert.equal(validDate('2025-02-29'), false)
  assert.equal(validDate('2024-02-29'), true)
  assert.equal(validTime('24:00'), false)
  assert.equal(validTime('00:00'), true)
  assert.deepEqual(calendarRoute('month/2024-12-31', date), { view: 'month', date: '2024-12-31' })
  assert.deepEqual(calendarRoute('bogus/2024-13-99', date), { view: 'schedule', date })
})

test('deleting a task preserves linked milestone progress and undo relinks only available records', () => {
  const data = sample()
  const task = data.tasks[0]
  task.status = 'Done'
  const milestone = data.projects[0].milestones[1]
  milestone.done = false
  milestone.taskId = task.id
  data.goals[0].taskId = task.id
  const undo = removeTask(data, task.id)
  assert.ok(undo)
  assert.ok(!data.tasks.includes(task))
  assert.equal(milestone.taskId, undefined)
  assert.equal(milestone.done, true)
  data.goals[0].taskId = 'replacement'
  undo(data)
  assert.equal(data.tasks[0].id, task.id)
  assert.equal(milestone.taskId, task.id)
  assert.equal(data.goals[0].taskId, 'replacement')
  undo(data)
  assert.equal(data.tasks.filter((item) => item.id === task.id).length, 1)
})

const fixture: HQEvent = {
  id: 'private_workspace_identifier',
  uid: 'private-address@example.org|once',
  title: 'Planning',
  date: '2026-03-08',
  time: '09:00',
  duration: 45,
  color: 'blue',
  location: 'Offsite office',
  notes: 'Internal only',
}
const allFields = { includeLocations: true, includeNotes: true }
const exportTime = new Date('2026-04-01T10:30:46.706Z')

test('export range covers the requested dates without adjacent month grid cells', () => {
  assert.deepEqual(exportRange('day', '2026-12-31'), { start: '2026-12-31', end: '2026-12-31' })
  assert.deepEqual(exportRange('schedule', '2026-12-31'), { start: '2026-12-31', end: '2027-01-06' })
  assert.deepEqual(exportRange('week', '2027-01-03'), { start: '2026-12-28', end: '2027-01-03' })
  const range = exportRange('month', '2024-02-15')
  assert.deepEqual(range, { start: '2024-02-01', end: '2024-02-29' })
  assert.equal(calendarFileName(range), 'Headquarters-2024-02-01_to_2024-02-29.ics')
  assert.equal(calendarFileName(exportRange('day', '2024-02-29')), 'Headquarters-2024-02-29.ics')
  const late = { ...fixture, date: '2024-01-31', time: '23:45', duration: 45 }
  const before = { ...late, duration: 15 }
  const spans = { ...late, duration: DAY * 40 }
  const last = { ...late, date: '2024-02-29' }
  const after = { ...late, date: '2024-03-01', time: '00:00' }
  assert.deepEqual(eventsInRange([before, late, spans, last, after], range), [late, spans, last])
})

test('calendar export uses local wall times, an exclusive all-day end and a UTC production stamp', async () => {
  const events: HQEvent[] = [
    { ...fixture, id: 'dst-start', time: '01:30', duration: 120 },
    { ...fixture, id: 'dst-end', date: '2026-11-01', time: '00:30', duration: 180 },
    { ...fixture, id: 'year', date: '2026-12-31', time: '23:45', duration: 75 },
    { ...fixture, id: 'midnight', time: '23:00', duration: 60 },
    { ...fixture, id: 'day', time: '', allDay: true, duration: DAY },
    { ...fixture, id: 'leap', time: '', allDay: true, duration: DAY * 3, date: '2024-02-28' },
  ]
  const raw = await calendarExport(events, allFields, exportTime)
  assert.ok(raw.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:'))
  assert.ok(raw.endsWith('END:VCALENDAR\r\n'))
  assert.equal(raw.match(/DTSTAMP:20260401T103046Z/g)?.length, events.length)
  assert.ok(raw.includes('DTSTART:20260308T013000\r\nDTEND:20260308T033000'))
  assert.ok(raw.includes('DTSTART:20261231T234500\r\nDTEND:20270101T010000'))
  assert.ok(raw.includes('DTSTART;VALUE=DATE:20240228\r\nDTEND;VALUE=DATE:20240302'))
  const result = calendarImport(raw)
  assert.equal(result.skipped, 0)
  assert.equal(result.truncated, false)
  assert.equal(result.recurring, false)
  const fields = (event: HQEvent) => [
    event.title,
    event.location,
    event.notes,
    event.date,
    event.time,
    event.duration,
    !!event.allDay,
  ]
  assert.deepEqual(result.events.map(fields), events.map(fields))
  const existing = events.map((event) => ({ ...event, uid: event.id + '@example.org|once' }))
  assert.equal(uniqueEvents(existing, result.events).length, 0)
})

test('text fields cannot inject properties, alarms, scheduling methods or another event', async () => {
  const event = {
    ...fixture,
    title: 'Blue, green; reds: C:\\work\r\nBEGIN:VEVENT\rATTENDEE:fake@example.org',
    location: 'East\u0000 wing\rEND:VEVENT\nMETHOD:REQUEST',
    notes: 'First\r\nSecond\u0085Third\u2028BEGIN:VALARM\u2029ACTION:DISPLAY\nEND:VALARM',
  }
  const raw = await calendarExport([event], allFields)
  const parsed = new ICAL.Component(ICAL.parse(raw))
  assert.equal(parsed.getAllSubcomponents().length, 1)
  assert.ok(!parsed.hasProperty('method'))
  const entry = parsed.getFirstSubcomponent('vevent')!
  assert.equal(entry.getAllSubcomponents().length, 0)
  assert.deepEqual(
    entry.getAllProperties().map((p) => p.name),
    ['uid', 'dtstamp', 'dtstart', 'dtend', 'summary', 'location', 'description'],
  )
  assert.equal(
    entry.getFirstPropertyValue('summary'),
    'Blue, green; reds: C:\\work\nBEGIN:VEVENT\nATTENDEE:fake@example.org',
  )
  assert.equal(entry.getFirstPropertyValue('location'), 'East wing\nEND:VEVENT\nMETHOD:REQUEST')
  assert.equal(
    entry.getFirstPropertyValue('description'),
    'First\nSecond\nThird\nBEGIN:VALARM\nACTION:DISPLAY\nEND:VALARM',
  )
  assert.doesNotMatch(raw, /[\u0000\u0085\u2028\u2029]/)
  assert.doesNotMatch(raw, /(?<!\r)\n|\r(?!\n)/)
})

test('UTF-8 folding respects the 75-octet limit including the continuation space', async () => {
  const event = {
    ...fixture,
    title: 'Résumé — 日本語 🌱'.repeat(12),
    location: '⚡️ Montréal 東京 '.repeat(27),
    notes: 'café 🪴, 수요일; 🌏 \\\\n '.repeat(72) + ' final',
  }
  const raw = await calendarExport([event], allFields)
  assert.match(raw, /\r\n /)
  assert.doesNotMatch(raw, /\ufffd/)
  for (const line of raw.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75)
  const [back] = calendarImport(raw).events
  assert.equal(back.title, event.title)
  assert.equal(back.location, event.location)
  assert.equal(back.notes, event.notes)
})

test('repeated export and reimport keep stable opaque UIDs without exporting private fields', async () => {
  const privateEvent = Object.freeze({ ...fixture, secret: 'model credential' })
  const minimal = { includeLocations: false, includeNotes: false }
  const first = await calendarExport([privateEvent], minimal, exportTime)
  const second = await calendarExport([privateEvent], minimal, exportTime)
  assert.equal(first, second)
  assert.doesNotMatch(
    first,
    /LOCATION:|DESCRIPTION:|Internal only|model credential|Offsite office|private_workspace_identifier|private-address|example\.org/,
  )
  const restored = calendarImport(first).events
  const ids = (raw: string) => raw.match(/^UID:[^\r\n]+/gm)
  const renamed = await calendarExport([{ ...privateEvent, date: '2027-01-01', title: 'Renamed' }], allFields)
  assert.deepEqual(ids(first), ids(renamed))
  const reexported = await calendarExport(restored, minimal)
  assert.deepEqual(ids(first), ids(reexported))
  assert.equal(uniqueEvents(restored, calendarImport(renamed).events).length, 0)
  const withLocation = await calendarExport([privateEvent], { includeLocations: true, includeNotes: false })
  assert.match(withLocation, /LOCATION:Offsite office/)
  assert.doesNotMatch(withLocation, /DESCRIPTION:|Internal only/)
})

test('each occurrence receives its own identifier and large calendars are not silently truncated', async () => {
  const events = Array.from({ length: 501 }, (_, index) => ({ ...fixture, id: 'item-' + index }))
  const raw = await calendarExport(events, allFields)
  assert.equal(new Set(raw.match(/^UID:[^\r\n]+/gm)).size, events.length)
  assert.equal(new ICAL.Component(ICAL.parse(raw)).getAllSubcomponents('vevent').length, events.length)
})

test('a malformed interval fails the whole export instead of producing a partial file', async () => {
  await assert.rejects(calendarExport([], allFields), RangeError)
  for (const values of [
    { date: '2026-02-29' },
    { time: '24:00' },
    { duration: -1 },
    { duration: 0.25 },
    { duration: DAY * 367 },
    { allDay: true, duration: 30 },
    { time: '10:00\r\nEND:VEVENT' },
  ]) {
    await assert.rejects(
      calendarExport([fixture, { ...fixture, id: 'invalid', ...values }], allFields),
      RangeError,
    )
  }
})
