import assert from 'node:assert/strict'
import test from 'node:test'
import { calendarImport, uniqueEvents } from '../src/calendarImport'
import { dateKey, pad } from '../src/utils'

const event = (...props: string[]) =>
  ['BEGIN:VEVENT', 'UID:series', 'SUMMARY:Walk', ...props, 'END:VEVENT'].join('\r\n')
function load(today: string, ...entries: string[]) {
  return calendarImport(
    ['BEGIN:VCALENDAR', 'VERSION:2.0', ...entries, 'END:VCALENDAR'].join('\r\n'),
    new Date(today + 'T12:00:00'),
  )
}
function local(instant: string) {
  const d = new Date(instant)
  return dateKey(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}
function starts(result: ReturnType<typeof load>) {
  return result.events.map((e) => e.date + ' ' + e.time)
}

test('a spring gap consumes no COUNT, an EXDATE still does, and a UTC move keeps the original key', () => {
  const result = load(
    '2026-03-07',
    event(
      'DTSTART;TZID=America/New_York:20260307T023000',
      'DURATION:PT15M',
      'RRULE:FREQ=DAILY;COUNT=4',
      'EXDATE:20260309T063000Z',
    ),
    event('RECURRENCE-ID:20260310T063000Z', 'DTSTART:20260310T081500Z', 'DURATION:PT45M'),
  )
  assert.deepEqual(starts(result), ['2026-03-07T07:30Z', '2026-03-10T08:15Z', '2026-03-11T06:30Z'].map(local))
  assert.equal(result.skipped, 1)
  assert.equal(result.events[1].uid, 'series|2026-03-10T02:30:00')
  assert.equal(result.events[1].duration, 45)
})

test('a half-hour gap on Lord Howe Island skips just the nonexistent start', () => {
  const result = load(
    '2026-10-03',
    event('DTSTART;TZID=Australia/Lord_Howe:20261003T021500', 'DURATION:PT10M', 'RRULE:FREQ=DAILY;COUNT=3'),
  )
  assert.deepEqual(starts(result), ['2026-10-02T15:45Z', '2026-10-04T15:15Z', '2026-10-05T15:15Z'].map(local))
  assert.equal(result.skipped, 1)
})

test('the first Berlin 02:30 in an autumn fold is the one addressed by the UTC cancellation', () => {
  const base = event(
    'DTSTART;TZID=Europe/Berlin:20261024T023000',
    'DURATION:PT15M',
    'RRULE:FREQ=DAILY;COUNT=3',
  )
  const result = load('2026-10-24', base)
  assert.deepEqual(starts(result), ['2026-10-24T00:30Z', '2026-10-25T00:30Z', '2026-10-26T01:30Z'].map(local))
  const cancelled = load('2026-10-24', base, event('RECURRENCE-ID:20261025T003000Z', 'STATUS:CANCELLED'))
  assert.deepEqual(starts(cancelled), [starts(result)[0], starts(result)[2]])
  assert.equal(cancelled.skipped, 1)
})

test('UNTIL compares instants and includes an exact match after the clocks change', () => {
  for (const [tz, until, expected] of [
    ['America/New_York', '20260308T125959Z', 1],
    ['America/New_York', '20260308T130000Z', 2],
    ['Asia/Kathmandu', '20260308T031500Z', 2],
  ] as const) {
    const result = load(
      '2026-03-07',
      event('DTSTART;TZID=' + tz + ':20260307T090000', 'RRULE:FREQ=DAILY;UNTIL=' + until),
    )
    assert.equal(result.events.length, expected, tz + ' ' + until)
  }
})

test('explicit RDATE adds to DTSTART and duplicate dates cannot restore an excluded instance', () => {
  const start = 'DTSTART;TZID=America/New_York:20260307T090000'
  const add = 'RDATE:20260308T130000Z,20260310T130000Z'
  const result = load('2026-03-07', event(start, add, 'DURATION:PT1H'))
  assert.deepEqual(starts(result), ['2026-03-07T14:00Z', '2026-03-08T13:00Z', '2026-03-10T13:00Z'].map(local))
  const combined = load(
    '2026-03-07',
    event(start, 'RRULE:FREQ=DAILY;COUNT=4', add, 'EXDATE;TZID=America/New_York:20260308T090000'),
  )
  assert.deepEqual(
    starts(combined),
    ['2026-03-07T14:00Z', '2026-03-09T13:00Z', '2026-03-10T13:00Z'].map(local),
  )
  assert.equal(combined.events.at(-1)?.uid, 'series|2026-03-10T09:00:00')
})

test('only the actual moved date determines inclusion at either end of the import window', () => {
  const result = load(
    '2026-03-15',
    event('DTSTART:20260228T103000', 'RRULE:FREQ=DAILY;COUNT=3'),
    event('RECURRENCE-ID:20260228T103000', 'DTSTART:20260301T150000'),
    event('RECURRENCE-ID:20260301T103000', 'DTSTART:20261001T103000'),
  )
  assert.deepEqual(starts(result), ['2026-03-01 15:00', '2026-03-02 10:30'])
  assert.equal(result.events[0].uid, 'series|2026-02-28T10:30:00')
})

test('hour-based durations run for the requested elapsed time across a daylight saving transition', () => {
  const result = load(
    '2026-03-08',
    event('DTSTART;TZID=America/New_York:20260308T013000', 'DURATION:PT2H', 'RRULE:FREQ=DAILY;COUNT=2'),
  )
  const first = result.events[0]
  const from = new Date('2026-03-08T06:30Z'),
    to = new Date('2026-03-08T08:30Z')
  assert.equal(first.duration, 120 + from.getTimezoneOffset() - to.getTimezoneOffset())
  assert.equal(result.events[1].duration, 120)
})

test('a mixed-zone DTEND defines a fixed elapsed duration for all occurrences', () => {
  const result = load(
    '2026-03-06',
    event(
      'DTSTART;TZID=America/New_York:20260307T090000',
      'DTEND:20260307T144500Z',
      'RRULE:FREQ=DAILY;COUNT=3',
    ),
  )
  assert.deepEqual(
    result.events.map((e) => e.duration),
    [45, 45, 45],
  )
})

test('all-day recurrence excludes dates, retains exclusive multi-day ends and tolerates a missing cancellation start', () => {
  const result = load(
    '2026-03-06',
    event(
      'DTSTART;VALUE=DATE:20260307',
      'DTEND;VALUE=DATE:20260309',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'EXDATE;VALUE=DATE:20260314',
    ),
    event('RECURRENCE-ID;VALUE=DATE:20260321', 'STATUS:CANCELLED'),
  )
  assert.deepEqual(
    result.events.map((e) => [e.date, e.time, e.duration]),
    [
      ['2026-03-07', '', 2880],
      ['2026-03-28', '', 2880],
    ],
  )
  assert.equal(result.skipped, 1)
})

test('long UIDs retain separate recurrence keys under the backup field limit', () => {
  const result = load(
    '2026-04-01',
    event('DTSTART:20260401T100000', 'RRULE:FREQ=DAILY;COUNT=3').replace(
      'UID:series',
      'UID:' + 'a'.repeat(1001),
    ),
  )
  assert.equal(uniqueEvents([], result.events).length, 3)
  assert.equal(uniqueEvents(result.events, result.events).length, 0)
  assert.ok(result.events.every((e) => e.uid && e.uid.length <= 1000))
})

test('all occurrences of a low-frequency rule remain bounded and subdaily rules are rejected', () => {
  const result = load(
    '2026-03-15',
    event('DTSTART:20260101T100000', 'RRULE:FREQ=DAILY'),
    event('DTSTART:20260316T080000', 'RRULE:FREQ=HOURLY;COUNT=5'),
  )
  assert.equal(result.events.length, 195)
  assert.equal(result.events[0].date, '2026-03-01')
  assert.equal(result.events.at(-1)?.date, '2026-09-11')
  assert.equal(result.skipped, 1)
})

test('bare recurrence IDs and exclusions in older exports follow the series wall clock', () => {
  const result = load(
    '2026-03-07',
    event(
      'DTSTART;TZID=America/New_York:20260307T093000',
      'DURATION:PT30M',
      'RRULE:FREQ=DAILY;COUNT=3',
      'EXDATE:20260308T093000',
    ),
    event('RECURRENCE-ID:20260309T093000', 'DTSTART;TZID=America/New_York:20260309T153000', 'DURATION:PT1H'),
  )
  assert.deepEqual(starts(result), ['2026-03-07T14:30Z', '2026-03-09T19:30Z'].map(local))
})

test('UTC THISANDFUTURE changes keep the new wall time after the first move, including a one-off cancellation', () => {
  const result = load(
    '2026-03-07',
    event('DTSTART;TZID=America/New_York:20260306T090000', 'RRULE:FREQ=DAILY;COUNT=5', 'DURATION:PT45M'),
    event(
      'RECURRENCE-ID;RANGE=THISANDFUTURE:20260307T140000Z',
      'DTSTART;TZID=America/New_York:20260307T110000',
      'DURATION:PT35M',
    ),
    event('RECURRENCE-ID:20260309T130000Z', 'STATUS:CANCELLED'),
  )
  assert.deepEqual(
    starts(result),
    ['2026-03-06T14:00Z', '2026-03-07T16:00Z', '2026-03-08T15:00Z', '2026-03-10T15:00Z'].map(local),
  )
  assert.deepEqual(
    result.events.map((e) => e.duration),
    [45, 35, 35, 35],
  )
  assert.equal(result.skipped, 1)
})

test('calendar-supplied time zones honor their own rules and do not leak to the next file', () => {
  const zone = [
    'BEGIN:VTIMEZONE',
    'TZID:Local/Season',
    'BEGIN:DAYLIGHT',
    'DTSTART:19700308T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
    'TZOFFSETFROM:-0500',
    'TZOFFSETTO:-0400',
    'END:DAYLIGHT',
    'BEGIN:STANDARD',
    'DTSTART:19701101T020000',
    'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
    'TZOFFSETFROM:-0400',
    'TZOFFSETTO:-0500',
    'END:STANDARD',
    'END:VTIMEZONE',
  ].join('\r\n')
  const base = event(
    'DTSTART;TZID=Local/Season:20261031T013000',
    'RRULE:FREQ=DAILY;COUNT=3',
    'DURATION:PT15M',
  )
  const result = load('2026-10-31', zone, base)
  assert.deepEqual(starts(result), ['2026-10-31T05:30Z', '2026-11-01T05:30Z', '2026-11-02T06:30Z'].map(local))
  const spring = load('2026-03-07', zone, base.replace('20261031T013000', '20260307T023000'))
  assert.deepEqual(starts(spring), ['2026-03-07T07:30Z', '2026-03-09T06:30Z', '2026-03-10T06:30Z'].map(local))
  assert.equal(load('2026-10-31', base).events.length, 0)
})

test('a nominal day and 24 elapsed hours have different end times across spring forward', () => {
  const eventStart = 'DTSTART;TZID=America/New_York:20260307T120000'
  const nominal = load('2026-03-07', event(eventStart, 'DURATION:P1D'))
  const elapsed = load('2026-03-07', event(eventStart, 'DURATION:PT24H'))
  assert.equal(elapsed.events[0].duration - nominal.events[0].duration, 60)
})

test('a bare end time and local UNTIL on a named series inherit its clock', () => {
  const result = load(
    '2026-03-07',
    event(
      'DTSTART;TZID=America/New_York:20260307T090000',
      'DTEND:20260307T093000',
      'RRULE:FREQ=DAILY;UNTIL=20260308T090000',
    ),
  )
  assert.deepEqual(starts(result), ['2026-03-07T14:00Z', '2026-03-08T13:00Z'].map(local))
  assert.deepEqual(
    result.events.map((e) => e.duration),
    [30, 30],
  )
})

test('weekly filters do not add an extra unmatched start or exceed COUNT', () => {
  const result = load(
    '2026-03-07',
    event('DTSTART:20260307T093000', 'RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=2'),
  )
  assert.deepEqual(starts(result), ['2026-03-09 09:30', '2026-03-11 09:30'])
  assert.equal(
    load('2026-03-07', event('DTSTART:20260307T093000', 'RRULE:FREQ=DAILY;UNTIL=20260306T093000')).events
      .length,
    0,
  )
})

test('period-valued RDATEs can add a meeting and override the length of one regular occurrence', () => {
  const result = load(
    '2026-03-07',
    event(
      'DTSTART;TZID=America/New_York:20260307T090000',
      'DURATION:PT30M',
      'RRULE:FREQ=DAILY;COUNT=2',
      'RDATE;VALUE=PERIOD:20260308T130000Z/20260308T144500Z',
      'RDATE;VALUE=PERIOD;TZID=America/New_York:20260312T090000/PT45M',
    ),
  )
  assert.deepEqual(starts(result), ['2026-03-07T14:00Z', '2026-03-08T13:00Z', '2026-03-12T13:00Z'].map(local))
  assert.deepEqual(
    result.events.map((e) => e.duration),
    [30, 105, 45],
  )
  assert.equal(result.events[1].uid, 'series|2026-03-08T09:00:00')
})

test('the first observance in an embedded zone supplies the offset before its transition', () => {
  const zone = [
    'BEGIN:VTIMEZONE',
    'TZID:Local/Short',
    'BEGIN:DAYLIGHT',
    'DTSTART:20260308T020000',
    'TZOFFSETFROM:-0500',
    'TZOFFSETTO:-0400',
    'END:DAYLIGHT',
    'BEGIN:STANDARD',
    'DTSTART:20261101T020000',
    'TZOFFSETFROM:-0400',
    'TZOFFSETTO:-0500',
    'END:STANDARD',
    'END:VTIMEZONE',
  ].join('\r\n')
  const result = load(
    '2026-03-07',
    zone,
    event(
      'DTSTART;TZID=Local/Short:20260307T040000',
      'DTEND;TZID=Local/Short:20260307T070000',
      'RRULE:FREQ=DAILY;COUNT=3',
    ),
  )
  assert.deepEqual(starts(result), ['2026-03-07T09:00Z', '2026-03-08T08:00Z', '2026-03-09T08:00Z'].map(local))
  // The viewer may be crossing a clock change during this three-hour event.
  const expected = ['2026-03-07T09:00Z', '2026-03-08T08:00Z', '2026-03-09T08:00Z'].map((value) => {
    const start = new Date(value)
    const end = new Date(+start + 180 * 60000)
    return 180 + start.getTimezoneOffset() - end.getTimezoneOffset()
  })
  assert.deepEqual(
    result.events.map((e) => e.duration),
    expected,
  )
  const fixed = [
    'BEGIN:VTIMEZONE',
    'TZID:Local/Fixed',
    'BEGIN:STANDARD',
    'DTSTART:20260307T000000',
    'TZOFFSETFROM:+0530',
    'TZOFFSETTO:+0530',
    'END:STANDARD',
    'END:VTIMEZONE',
  ].join('\r\n')
  const once = load('2026-03-07', fixed, event('DTSTART;TZID=Local/Fixed:20260307T003000', 'DURATION:PT1H'))
  assert.deepEqual(starts(once), [local('2026-03-06T19:00Z')])
})

test('negative daylight saving in an embedded zone affects only the repeated hour', () => {
  const zone = [
    'BEGIN:VTIMEZONE',
    'TZID:Local/Irish',
    'BEGIN:STANDARD',
    'DTSTART:20260329T010000',
    'TZOFFSETFROM:+0000',
    'TZOFFSETTO:+0100',
    'END:STANDARD',
    'BEGIN:DAYLIGHT',
    'DTSTART:20261025T020000',
    'TZOFFSETFROM:+0100',
    'TZOFFSETTO:+0000',
    'END:DAYLIGHT',
    'END:VTIMEZONE',
  ].join('\r\n')
  const result = load(
    '2026-10-25',
    zone,
    event(
      'DTSTART;TZID=Local/Irish:20261025T013000',
      'DURATION:PT5M',
      'RDATE;TZID=Local/Irish:20261025T023000',
    ),
  )
  assert.deepEqual(starts(result), ['2026-10-25T00:30Z', '2026-10-25T02:30Z'].map(local))
})

test('two source clocks showing the same hour keep distinct occurrence IDs when their instants differ', () => {
  const result = load(
    '2026-03-07',
    event(
      'DTSTART;TZID=America/New_York:20260307T093000',
      'RRULE:FREQ=DAILY;COUNT=2',
      'RDATE;TZID=Europe/London:20260307T093000',
    ),
  )
  const saved = uniqueEvents([], result.events)
  assert.deepEqual(
    saved.map((e) => e.date + ' ' + e.time),
    ['2026-03-07T09:30Z', '2026-03-07T14:30Z', '2026-03-08T13:30Z'].map(local),
  )
  assert.equal(saved[1].uid, 'series|2026-03-07T09:30:00')
})

test('an explicit UTC RDATE compares to a floating schedule in the viewer’s time zone', () => {
  const result = load(
    '2026-03-07',
    event('DTSTART:20260307T093000', 'RRULE:FREQ=DAILY;COUNT=3', 'RDATE:20260308T093000Z'),
  )
  const times = ['2026-03-07 09:30', '2026-03-08 09:30', '2026-03-09 09:30', local('2026-03-08T09:30Z')]
  assert.deepEqual(starts(result).sort(), [...new Set(times)].sort())
})

test('an unsupported optional RDATE zone cannot erase a valid weekly schedule', () => {
  const result = load(
    '2026-03-07',
    event(
      'DTSTART;TZID=America/New_York:20260307T093000',
      'RRULE:FREQ=WEEKLY;COUNT=3',
      'RDATE;TZID=Unknown/Extra:20260312T093000',
    ),
  )
  assert.deepEqual(starts(result), ['2026-03-07T14:30Z', '2026-03-14T13:30Z', '2026-03-21T13:30Z'].map(local))
  assert.equal(result.skipped, 1)
})
