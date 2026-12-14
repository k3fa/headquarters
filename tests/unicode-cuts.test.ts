import assert from 'node:assert/strict'
import test from 'node:test'
import { calendarImport, uniqueEvents } from '../src/calendarImport'
import { calendarExport } from '../src/plan/calendarExport'
import { readFile } from '../src/imports'
import { empty, sample } from '../src/sample'
import { localReply } from '../src/assistant/planner'
import { readReply } from '../src/assistant/actions'
import { conversation, workspaceText } from '../src/assistant/context'
import { careerSuggestions } from '../src/workspace/logic'
import { planFile, applyFilePlan } from '../src/fileLinks/model'

const now = new Date(2027, 3, 1, 11)
const atLimit = (limit: number) => '🌳'.repeat(Math.floor((limit - 1) / 2)) + '月' + '🦜'

test('imported note titles preserve a full non-BMP character only when it fits', async () => {
  for (const end of [atLimit(240), '🦜'.repeat(120)]) {
    const name = end + '.md'
    const result = await readFile(new File(['本🌳'], name))
    assert.ok(result.kind === 'note')
    assert.equal(result.note.source, name)
    assert.equal(result.note.title, end.length > 240 ? end.slice(0, -2) : end)
  }
})

function importedCalendar() {
  const uid = '測'.repeat(994) + '🎨'
  const text = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTART:20270401T103000',
    'DURATION:PT30M',
    'SUMMARY:' + atLimit(240),
    'LOCATION:' + atLimit(500),
    'DESCRIPTION:' + atLimit(2000),
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  return calendarImport(text, now)
}

test('calendar fields survive import, UTF-8 export and reimport without split characters', async () => {
  const [event] = importedCalendar().events
  assert.equal(event.title, atLimit(240).slice(0, -2))
  assert.equal(event.location, atLimit(500).slice(0, -2))
  assert.equal(event.notes, atLimit(2_000).slice(0, -2))
  const text = await calendarExport([event], { includeLocations: true, includeNotes: true }, now)
  assert.doesNotMatch(text, /\ufffd/)
  const [again] = calendarImport(text, now).events
  assert.equal(again.title, event.title)
  assert.equal(again.location, event.location)
  assert.equal(again.notes, event.notes)
})

test('a preexisting file link recognizes a calendar ID clipped across a Unicode pair', async () => {
  const result = importedCalendar()
  const [event] = result.events
  assert.doesNotMatch(event.uid!, /[\ud800-\udfff]/u)
  const old = { ...event, id: 'old', title: 'Earlier name', uid: '測'.repeat(994) + '\ud83c|once' }
  assert.deepEqual(uniqueEvents([old], [event]), [])
  const data = empty()
  const before = await planFile(data, { kind: 'calendar', result: { ...result, events: [old] } })
  applyFilePlan(data, before)
  const after = await planFile(data, { kind: 'calendar', result }, before.tracking)
  assert.equal(after.changed, 1)
  assert.equal(after.added, 0)
  assert.equal(after.absent, 0)
  assert.equal(after.writes[0].id, old.id)
})

test('local note excerpts keep complete characters at both ends of a matched window', () => {
  const data = empty()
  const middle = '地'.repeat(79) + 'light' + '味'.repeat(274)
  const text = '🌱' + middle + '🌿'
  data.notes.push({ id: 'n', title: 'Garden', text, updated: now.toISOString() })
  const result = localReply('Notes about light', data, now)
  assert.equal(result.content, 'Garden\n…' + middle + '…')
  assert.equal(data.notes[0].text, text)
})

test('context, transcript excerpts and text replies respect the same limits without split pairs', () => {
  const data = sample(now)
  data.profile.bio = '本'.repeat(598) + '🚲坂'
  const context = workspaceText(data, { sources: ['career'], noteIds: [] }, '2027-04-01')
  assert.equal(JSON.parse(context).profile.bio, '本'.repeat(598) + '…')
  const message = conversation([{ role: 'user', content: '南'.repeat(1998) + '🎶東' }])
  assert.equal(message[0].content, '南'.repeat(1998) + '…')
  assert.equal(readReply(atLimit(40_000)).content, atLimit(40_000).slice(0, -2))
})

test('completed project summaries do not split characters at the career entry limit', () => {
  const data = sample(now)
  const project = data.projects[0]
  project.milestones = Array.from({ length: 100 }, (_, i) => ({
    id: 'm' + i,
    title: '東'.repeat(197) + (i === 99 ? '🐝' : ''),
    date: '',
    done: true,
  }))
  const summary = careerSuggestions(data).find((s) => s.draft.title === project.title)!.draft.summary
  assert.equal(summary.length, 19_999)
  assert.ok(summary.endsWith('東'))
})
