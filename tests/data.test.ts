import assert from 'node:assert/strict'
import test from 'node:test'
import { empty, sample } from '../src/sample'
import { readBackup } from '../src/validation'
import { calendarImport, uniqueEvents } from '../src/calendarImport'
import { safeUrl, addDays, dateKey } from '../src/utils'
import { readFile } from '../src/imports'

const now = new Date(2027, 3, 1, 11)
test('backups round trip with no provider state', () => {
  for (const data of [empty(), sample(now)]) {
    const json = JSON.stringify({ ...data, access_token: 'not a credential' })
    assert.deepEqual(readBackup(json), data)
  }
})
test('reject invalid links, dates, duplicated objects and malformed files', () => {
  const data = sample(now)
  for (const changes of [
    { version: 3 },
    { tasks: [data.tasks[0], data.tasks[0]] },
    { events: [{ ...data.events[0], date: '2026-02-30' }] },
    { posts: [{ ...data.posts[0], url: 'javascript:alert(1)' }] },
  ]) {
    assert.throws(() => readBackup(JSON.stringify({ ...data, ...changes })))
  }
  assert.throws(() => readBackup('{"note":'))
  assert.equal(safeUrl('https://user:abc@example.com'), '')
  assert.equal(safeUrl('https://example.org'), 'https://example.org/')
  assert.equal(addDays('2028-02-28', 1), '2028-02-29')
})
test('notes and markdown import as inert text', async () => {
  const raw = '<script>TEST</script>'
  const result = await readFile(new File([raw], 'Thoughts.md'))
  assert.ok(result.kind === 'note')
  assert.equal(result.note.title, 'Thoughts')
  assert.equal(result.note.text, raw)
  await assert.rejects(readFile(new File(['a'], 'note.exe')))
})
function event(...props: string[]) {
  return ['BEGIN:VEVENT', ...props, 'END:VEVENT'].join('\r\n')
}
function ics(...entries: string[]) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', ...entries, 'END:VCALENDAR'].join('\r\n')
}
test('all-day dates, cancelled events and duplicates', () => {
  const data = ics(
    event('UID:summer', 'DTSTART;VALUE=DATE:20270401', 'DTEND;VALUE=DATE:20270403', 'SUMMARY:Spring'),
    event('UID:cancel', 'STATUS:CANCELLED', 'DTSTART:20270401T100000'),
  )
  const result = calendarImport(data, now)
  assert.equal(result.events.length, 1)
  assert.equal(result.skipped, 1)
  assert.equal(result.events[0].duration, 2880)
  assert.equal(result.events[0].date, '2027-04-01')
  assert.equal(result.events[0].time, '')
  assert.equal(uniqueEvents(result.events, calendarImport(data, now).events).length, 0)
})
test('IANA zones and UTC refer to the same instant', () => {
  const events = calendarImport(
    ics(
      event('UID:utc', 'DTSTART:20270401T150000Z', 'DTEND:20270401T154500Z', 'SUMMARY:UTC'),
      event(
        'UID:local',
        'DTSTART;TZID=America/Denver:20270401T090000',
        'DTEND;TZID=America/Denver:20270401T094500',
        'SUMMARY:Local',
      ),
    ),
    now,
  ).events
  assert.equal(events.length, 2)
  assert.equal(events[0].duration, 45)
  assert.equal(events[0].time, events[1].time)
  assert.equal(events[1].date, dateKey(new Date('2027-04-01T15:00:00Z')))
})
test('recurrence respects exclusion and finite window', () => {
  const result = calendarImport(
    ics(
      event(
        'UID:weekly',
        'DTSTART:20270401T093000',
        'DTEND:20270401T100000',
        'RRULE:FREQ=WEEKLY;COUNT=5',
        'EXDATE:20270408T093000',
        'SUMMARY:Team',
      ),
    ),
    now,
  )
  assert.equal(result.events.length, 4)
  assert.ok(result.recurring)
  assert.ok(result.events.every((x) => x.duration === 30 && x.time === '09:30'))
  assert.ok(!result.events.some((x) => x.date === '2027-04-08'))
})
