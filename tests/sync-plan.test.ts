import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calendarEvents, dayPlan, originOf, taskSuggestionKey } from '../src/sync/plan'
import { eventsOn, eventInterval, minutes } from '../src/plan/logic'
import type { SyncedItem } from '../src/sync/types'
import type { Task, HQEvent } from '../src/types'

const today = '2026-12-14'
const instant = (time: string) => new Date(today + 'T' + time).getTime()
const hit = (id: string, title: string, kind: SyncedItem['kind'], time: string): SyncedItem => ({
  id,
  title,
  kind,
  sourceId: kind,
  at: instant(time),
})
const meeting = {
  ...hit('forum', 'Winter forum', 'calendar', '10:00'),
  end: instant('11:00'),
  calendar: 'Rehearsals',
}
const note = { ...hit('request', 'Book review', 'mail', '07:52'), unread: true, mailbox: 'Inbox' }
const document = hit('artifact', 'Museum brief', 'drive', '07:00')
const job: Task = {
  id: 'task',
  title: 'Sketch',
  date: today,
  time: '',
  priority: true,
  status: 'Next',
  projectId: '',
  notes: '',
  url: '',
}
const local: HQEvent = {
  id: 'reserved',
  title: 'Call',
  date: today,
  time: '09:15',
  color: 'blue',
  duration: 15,
  notes: '',
  location: '',
}
const options = () => ({
  now: new Date(instant('08:00')),
  tasks: [job],
  events: calendarEvents([local], [meeting]),
  mail: [note],
  files: [document],
  sources: ['mail', 'calendar', 'drive'].map((id) => ({ id, label: id + ' account' })),
  dismissed: new Set<string>(),
})

test('local and connected calendars reserve time before the planner places tasks, meeting prep, mail and files', () => {
  const input = options()
  const original = JSON.stringify(input)
  const rows = dayPlan(input)
  assert.deepEqual(
    rows.map((t) => [t.title, t.start, t.end]),
    [
      ['Prepare for Winter forum', '09:00', '09:15'],
      ['Sketch', '09:30', '10:00'],
      ['Review Book review', '11:00', '11:15'],
      ['Review Museum brief', '11:15', '11:30'],
    ],
  )
  assert.equal(JSON.stringify(input), original)
  assert.equal(rows[1].task, job)
  assert.equal(rows[2].item, note)
  assert.deepEqual(dayPlan({ ...input, sources: [] }), [])
  assert.equal(
    dayPlan({ ...input, sources: [{ id: 'drive', label: 'Drive' }] }).some(
      (row) => row.item?.kind === 'mail',
    ),
    false,
  )
})

test('elapsed minutes, timed tasks, ongoing meetings and all-day events never become free slots', () => {
  const input = options()
  const rows = dayPlan({ ...input, now: new Date(instant('09:31:01')), tasks: [{ ...job, time: '09:45' }] })
  assert.deepEqual(
    rows.map((t) => [t.start, t.end]),
    [
      ['11:00', '11:15'],
      ['11:15', '11:30'],
      [undefined, undefined],
    ],
  )
  assert.equal(rows[2].title, 'Prepare for Winter forum')
  assert.equal(rows[2].fullDay, false)
  assert.ok(!rows.some((t) => t.task))
  const during = dayPlan({ ...input, now: new Date(instant('10:15:00')) })
  assert.equal(during[0].start, '11:00')
  assert.ok(!during.some((t) => t.item?.id === meeting.id))
  const blocked = dayPlan({ ...input, events: [{ ...local, time: '', allDay: true, duration: 1440 }] })
  assert.ok(blocked.length && blocked.every((t) => t.fullDay && !t.start && !t.end))
  const late = dayPlan({ ...input, now: new Date(instant('16:45:01')) })
  assert.ok(late.length && late.every((t) => t.fullDay && !t.start && !t.end))
  const partial = dayPlan({ ...input, now: new Date(instant('16:45:00')) })
  assert.equal(partial[0].end, '17:00')
  assert.equal(partial.filter((t) => t.start).length, 1)
})

test('read-only projection deduplicates local and external meetings without rewriting either input', () => {
  const duplicate = { ...local, title: ' WINTER  FORUM ', time: '10:00', duration: 60 }
  const storage = [duplicate]
  const items = [
    meeting,
    { ...meeting, id: 'copy', sourceId: 'another' },
    { ...meeting, id: 'missing', end: undefined },
  ]
  const shown = calendarEvents(storage, items)
  assert.deepEqual(shown, [duplicate])
  assert.equal(shown[0], duplicate)
  assert.equal(originOf(shown[0]), undefined)
  assert.equal(originOf(calendarEvents([], items)[0]), meeting)
  assert.equal(calendarEvents([], items).length, 1)
  assert.equal(calendarEvents([], [{ ...meeting, end: meeting.at }])[0].duration, 1)
  assert.equal(storage.length, 1)
  assert.equal(items.length, 3)
  assert.equal(originOf({ ...local, source: meeting } as HQEvent), undefined)
})

test('civil days, repeated hours, overnight busy intervals and exclusive midnights survive DST changes', () => {
  const tz = process.env.TZ
  try {
    process.env.TZ = 'America/New_York'
    for (const day of ['2026-03-08', '2026-11-01']) {
      const start = new Date(day + 'T00:00:00')
      const end = new Date(start)
      end.setDate(start.getDate() + 1)
      assert.notEqual(end.valueOf() - start.valueOf(), 86400000)
      const events = calendarEvents(
        [],
        [{ ...meeting, allDay: true, at: start.valueOf(), end: end.valueOf() }],
      )
      assert.equal(events[0].date, day)
      assert.equal(events[0].duration, 1440)
      assert.equal(eventsOn(events, day).length, 1)
      assert.equal(eventsOn(events, day === '2026-03-08' ? '2026-03-09' : '2026-11-02').length, 0)
    }
    const repeated = calendarEvents(
      [],
      [
        {
          ...meeting,
          at: Date.parse('2026-11-01T01:30:00-04:00'),
          end: Date.parse('2026-11-01T01:30:00-05:00'),
        },
      ],
    )
    assert.equal(repeated[0].duration, 60)
    const overnight = calendarEvents(
      [],
      [{ ...meeting, at: Date.parse('2026-12-13T23:46:00-05:00'), end: instant('11:06:42') }],
    )
    assert.deepEqual(eventInterval(overnight[0], today), { start: -14, end: 667 })
    assert.equal(dayPlan({ ...options(), events: overnight })[0].start, '11:10')
  } finally {
    if (tz === undefined) delete process.env.TZ
    else process.env.TZ = tz
  }
})

test('do not propose spam, trash, stale items, unconnected sources, duplicates, or saved and dismissed suggestions', () => {
  const input = options()
  const mail = [
    'Spam',
    'Deleted Items',
    'Trash',
    '[Gmail]/Spam',
    'Junk E-mail',
    'Drafts',
    'Sent Mail',
    'Mailbox/Junk',
    'Outbox',
  ].map((mailbox, i) => ({ ...note, mailbox, title: 'Unwanted ' + i, id: String(i) }))
  mail.push({ ...note, title: 'Old', id: 'old', at: 0 }, { ...note, id: 'copy', title: 'BOOK REVIEW' }, note)
  const plan = dayPlan({ ...input, mail })
  assert.equal(plan.filter((t) => t.item?.kind === 'mail').length, 1)
  assert.equal(plan.length, 4)
  assert.ok(plan.every((t) => /^[a-z0-9]+\.[a-z0-9]+$/.test(t.key)))
  assert.equal(dayPlan({ ...input, mail, dismissed: new Set(plan.map((t) => t.key)) }).length, 0)
  const original = dayPlan(input)
  assert.deepEqual(dayPlan({ ...input, dismissed: new Set(original.map((t) => t.key)) }), [])
  const saved = { ...job, id: 'added', title: 'Review Book review' }
  const result = dayPlan({
    ...input,
    tasks: [saved],
    dismissed: new Set([taskSuggestionKey(today, saved.id)]),
  })
  assert.ok(!result.some((t) => t.item?.id === note.id || t.task?.id === saved.id))
})

test('large inputs stay bounded, avoid overlapped slots, and keep suggested titles valid for the task editor', () => {
  const input = options()
  const mail = Array.from({ length: 150 }, (_, i) => ({
    ...note,
    id: 'item' + i,
    title: i + ' 🪴'.repeat(150),
  }))
  const plan = dayPlan({ ...input, mail })
  assert.equal(plan.length, 6)
  assert.equal(new Set(plan.map((t) => t.key)).size, 6)
  for (let i = 0; i < plan.length; i++) {
    const row = plan[i]
    assert.ok(row.title.length <= 240)
    assert.ok(!/[\uD800-\uDBFF]$/.test(row.title))
    if (i) assert.ok(minutes(plan[i - 1].end!) <= minutes(row.start!))
  }
})

test('suggestions preserve an existing action prefix, even with mixed case', () => {
  const input = options()
  input.mail = [{ ...note, title: 'Review the calendar' }]
  input.events = calendarEvents([], [{ ...meeting, title: 'PREPARE FOR training' }])
  const titles = dayPlan(input).map((r) => r.title)
  assert(titles.includes('Review the calendar'))
  assert(titles.includes('PREPARE FOR training'))
})
