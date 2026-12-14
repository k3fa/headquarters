import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyFilePlan, planFile, planUnlink, type LinkedImport } from '../src/fileLinks/model'
import { readFile } from '../src/imports'
import { calendarImport } from '../src/calendarImport'
import { empty } from '../src/sample'
import type { HQEvent, Note } from '../src/types'
import { dateKey } from '../src/utils'

function note(text = 'Local text', id = 'note1'): Note {
  return { id, title: 'file', text, source: 'file.txt', updated: '2026-01-01T00:00:00.000Z' }
}
function event(id: string, time: string, extra: Partial<HQEvent> = {}): HQEvent {
  return {
    id,
    uid: 'private-' + id,
    title: 'Check in',
    date: '2026-01-01',
    time,
    duration: 15,
    color: 'blue',
    location: '',
    notes: '',
    ...extra,
  }
}
function calendar(...events: HQEvent[]): LinkedImport {
  return { kind: 'calendar', result: { events, skipped: 0, recurring: false, truncated: false } }
}

test('Text refresh is a preview, retains identity, ignores parser timestamps and tracks only digests', async () => {
  const data = empty()
  const file = await readFile(new File(['Private café notes'], 'file.txt'))
  assert.ok(file.kind === 'note')
  const add = await planFile(data, file)
  assert.equal(add.added, 1)
  assert.equal(data.notes.length, 0)
  assert.match(add.tracking.records[0].digest, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(JSON.stringify(add.tracking), /Private|café|file.txt/)
  applyFilePlan(data, add)
  const current = data.notes[0]
  const unchanged = await planFile(data, { kind: 'note', note: note(current.text, 'fresh') }, add.tracking)
  assert.equal(unchanged.writes.length, 0)
  const changed = await planFile(data, { kind: 'note', note: note('Revision', 'fresh') }, add.tracking)
  assert.equal(changed.changed, 1)
  assert.equal(current.text, 'Private café notes')
  applyFilePlan(data, changed)
  assert.equal(data.notes.length, 1)
  assert.equal(data.notes[0].id, current.id)
  assert.equal(data.notes[0].text, 'Revision')
  const remove = await planUnlink(data, changed.tracking)
  assert.deepEqual(remove.removable, [current.id])
  applyFilePlan(data, remove)
  assert.equal(data.notes.length, 0)
})

test('Edited and deleted local copies are neither overwritten nor resurrected by refresh', async () => {
  const data = empty()
  const pending = await planFile(data, { kind: 'note', note: note() })
  applyFilePlan(data, pending)
  const replacement = { kind: 'note', note: note('From disk') } as const
  data.notes[0].title = 'Keep this name'
  const blocked = await planFile(data, replacement, pending.tracking)
  assert.equal(blocked.edited, 1)
  assert.equal(blocked.writes.length, 0)
  const unlink = await planUnlink(data, blocked.tracking)
  assert.equal(unlink.edited, 1)
  assert.equal(unlink.removable.length, 0)
  applyFilePlan(data, unlink)
  assert.equal(data.notes[0].title, 'Keep this name')
  data.notes.shift()
  const deleted = await planFile(data, replacement, blocked.tracking)
  assert.equal(deleted.deleted, 1)
  assert.equal(deleted.writes.length, 0)
  assert.equal(deleted.tracking.records.length, 1)
})

test('Duplicate pre-existing notes and events never become owned by a file link', async () => {
  const data = empty()
  data.notes.push(note('Duplicate'))
  const copy = await planFile(data, { kind: 'note', note: note('Duplicate', 'new') })
  assert.equal(copy.duplicates, 1)
  assert.equal(copy.tracking.records.length, 0)
  data.events.push(event('original', '10:00'))
  const add = await planFile(
    data,
    calendar(
      event('same-time', '10:00'),
      event('same-uid', '11:00', { uid: 'private-original' }),
      event('unique', '09:00'),
      event('duplicate', '09:00'),
    ),
  )
  assert.equal(add.added, 1)
  assert.equal(add.duplicates, 3)
  assert.doesNotMatch(JSON.stringify(add.tracking), /private-|Check in/)
  applyFilePlan(data, add)
  const remove = await planUnlink(data, add.tracking)
  assert.deepEqual(remove.removable, ['unique'])
  applyFilePlan(data, remove)
  assert.deepEqual(data.events, [event('original', '10:00')])
  assert.equal(data.notes.length, 1)
})

test('A calendar refresh updates only unchanged owned copies and retains events removed at the source', async () => {
  const data = empty()
  const add = await planFile(
    data,
    calendar(event('a', '09:00'), event('b', '10:00'), event('c', '11:00'), event('d', '12:00')),
  )
  applyFilePlan(data, add)
  data.events[1].notes = 'Keep'
  data.events.splice(2, 1)
  const refresh = await planFile(
    data,
    calendar(
      event('new-a', '09:30', { uid: 'private-a' }),
      event('new-b', '10:30', { uid: 'private-b' }),
      event('new-c', '11:30', { uid: 'private-c' }),
      event('e', '15:30'),
    ),
    add.tracking,
  )
  assert.deepEqual(
    [refresh.added, refresh.changed, refresh.edited, refresh.deleted, refresh.absent],
    [1, 1, 1, 1, 1],
  )
  applyFilePlan(data, refresh)
  assert.deepEqual(
    data.events.map((item) => [item.id, item.time]),
    [
      ['a', '09:30'],
      ['b', '10:00'],
      ['d', '12:00'],
      ['e', '15:30'],
    ],
  )
  const remove = await planUnlink(data, refresh.tracking)
  applyFilePlan(data, remove)
  assert.deepEqual(
    data.events.map((item) => item.id),
    ['b'],
  )
  assert.equal(data.events[0].notes, 'Keep')
})

test('A skipped calendar change cannot introduce a second-order duplicate', async () => {
  const data = empty()
  data.events.push(event('other', '11:00'))
  const add = await planFile(data, calendar(event('a', '09:00'), event('b', '10:00')))
  applyFilePlan(data, add)
  const changed = await planFile(data, calendar(event('a', '10:00'), event('b', '11:00')), add.tracking)
  assert.equal(changed.duplicates, 2)
  assert.equal(changed.writes.length, 0)
  assert.deepEqual(
    data.events.map((item) => item.time),
    ['11:00', '09:00', '10:00'],
  )
})

test('A stale preview or unlink cannot overwrite changes made while a dialog was open', async () => {
  const data = empty()
  const add = await planFile(data, calendar(event('a', '09:00')))
  applyFilePlan(data, add)
  const refresh = await planFile(data, calendar(event('a', '10:00')), add.tracking)
  const remove = await planUnlink(data, add.tracking)
  data.events[0].title = 'Recent edit'
  assert.throws(() => applyFilePlan(data, refresh), /workspace changed/)
  assert.throws(() => applyFilePlan(data, remove), /workspace changed/)
  assert.equal(data.events[0].title, 'Recent edit')
  await assert.rejects(planFile(data, { kind: 'note', note: note() }, add.tracking), /changed type/)
})

test('iCalendar occurrence IDs survive parsing while regenerated local IDs do not create duplicates', async () => {
  const raw =
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:demo\r\nSUMMARY:Planning\r\n' +
    'DTSTART:20260309T110000\r\nDTEND:20260309T113000\r\nRRULE:FREQ=DAILY;COUNT=3\r\nEND:VEVENT\r\nEND:VCALENDAR'
  const parse = (text: string): LinkedImport => ({
    kind: 'calendar',
    result: calendarImport(text, new Date('2026-03-09T12:00:00Z')),
  })
  const data = empty()
  const add = await planFile(data, parse(raw))
  assert.equal(add.added, 3)
  applyFilePlan(data, add)
  const oldIds = data.events.map((item) => item.id)
  const same = await planFile(data, parse(raw), add.tracking)
  assert.equal(same.writes.length, 0)
  const update = await planFile(data, parse(raw.replace('Planning', 'Check in')), add.tracking)
  assert.equal(update.changed, 3)
  applyFilePlan(data, update)
  assert.deepEqual(
    data.events.map((item) => item.id),
    oldIds,
  )
  assert.ok(data.events.every((item) => item.title === 'Check in'))
})

test('Linked calendar refresh matches UTC exceptions across DST and keeps cancelled copies', async () => {
  const parse = (...exceptions: string[]): LinkedImport => {
    const raw = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:daily',
      'SUMMARY:Planning',
      'DTSTART;TZID=America/New_York:20260306T090000',
      'DTEND;TZID=America/New_York:20260306T093000',
      'RRULE:FREQ=DAILY;COUNT=5',
      'END:VEVENT',
      ...exceptions,
      'END:VCALENDAR',
    ].join('\r\n')
    return { kind: 'calendar', result: calendarImport(raw, new Date('2026-03-08T12:00:00Z')) }
  }
  const data = empty()
  const initial = await planFile(data, parse())
  applyFilePlan(data, initial)
  assert.equal(new Set(data.events.map((item) => item.uid)).size, 5)
  data.events[1].notes = 'Keep this local edit'
  const original = structuredClone(data.events)

  // New York's 09:00 is 14:00 UTC on March 7 and 13:00 UTC on March 8.
  const source = parse(
    'BEGIN:VEVENT',
    'UID:daily',
    'RECURRENCE-ID:20260307T140000Z',
    'SUMMARY:Changed at source',
    'DTSTART:20260307T153000Z',
    'DTEND:20260307T160000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:daily',
    'RECURRENCE-ID:20260308T130000Z',
    'SUMMARY:Moved',
    'DTSTART:20260308T143000Z',
    'DTEND:20260308T150000Z',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:daily',
    'RECURRENCE-ID;TZID=America/New_York:20260309T090000',
    'STATUS:CANCELLED',
    'END:VEVENT',
  )
  const refresh = await planFile(data, source, initial.tracking)
  assert.deepEqual(
    [refresh.added, refresh.changed, refresh.edited, refresh.absent, refresh.duplicates],
    [0, 1, 1, 1, 0],
  )
  const moved = new Date('2026-03-08T14:30:00Z')
  const time = moved.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  const expected = { ...original[2], title: 'Moved', date: dateKey(moved), time }
  assert.deepEqual(refresh.writes, [expected])
  applyFilePlan(data, refresh)
  assert.deepEqual(data.events, [original[0], original[1], expected, original[3], original[4]])
  const repeated = await planFile(data, source, refresh.tracking)
  assert.equal(repeated.writes.length, 0)
  assert.equal(repeated.absent, 1)
})
