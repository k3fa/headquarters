import assert from 'node:assert/strict'
import test from 'node:test'
import { applySelection, messageNote, newItems, type PreviewItem, type MailItem } from '../src/importSources'
import { empty } from '../src/sample'
import { readWorkspace, serializeWorkspace } from '../src/validation'
import { workspaceText, emptyScope } from '../src/assistant/context'

async function mail(id: string): Promise<MailItem> {
  const note = await messageNote({
    id,
    from: 'Example <sender@example.invalid>',
    received: 'Dec 14',
    subject: 'Museum ticket',
    text: 'Collect at noon.',
  })
  return {
    kind: 'mail',
    note,
    sender: 'Example',
    received: 'Dec 14',
    excerpt: 'Collect at noon.',
    shortened: false,
  }
}
const event: PreviewItem = {
  kind: 'calendar',
  event: {
    id: 'local-event',
    uid: 'eventkit.opaque',
    title: 'Visit exhibit',
    time: '13:00',
    date: '2026-12-14',
    duration: 60,
    location: 'Private meeting place',
    notes: '',
    color: 'blue',
  },
}
test('Apple Mail and EML representations share a stable opaque note key after save and restore', async () => {
  const a = await mail('<fixture@local.invalid>')
  const b = await mail('fixture@local.invalid')
  const data = empty()
  assert.equal(newItems(data, [a, b]).length, 1)
  assert.equal(applySelection(data, [a]), true)
  data.notes[0].text = 'Edited text'
  const saved = serializeWorkspace(data)
  assert.doesNotMatch(saved, /fixture@local.invalid/)
  const restored = readWorkspace(saved).data
  assert.deepEqual(newItems(restored, [b]), [])
  assert.equal(restored.notes[0].text, 'Edited text')
})
test('a calendar duplicate invalidates the entire selection on a late concurrent change', () => {
  const data = empty()
  assert.equal(applySelection(data, [event]), true)
  data.events[0] = { ...data.events[0], title: 'Rescheduled', time: '14:00' }
  const next: PreviewItem = {
    kind: 'calendar',
    event: { ...event.event, id: 'other', uid: 'eventkit.other', date: '2026-12-15' },
  }
  assert.deepEqual(newItems(data, [event, next]), [next])
  assert.equal(applySelection(data, [event, next]), false)
  assert.deepEqual(
    data.events.map((e) => e.title),
    ['Rescheduled'],
  )
  assert.equal(applySelection(data, [next]), true)
})
test('AI requests omit imported records by default and include only explicitly selected context', async () => {
  const data = empty()
  const note = await mail('mail-fixture')
  applySelection(data, [event, note])
  const today = '2026-12-14'
  assert.equal(workspaceText(data, emptyScope, today), '')
  const calendar = workspaceText(data, { sources: ['calendar'], noteIds: [] }, today)
  assert.match(calendar, /Visit exhibit/)
  assert.doesNotMatch(calendar, /opaque|Private meeting place|Museum|Collect|sender/)
  const selected = workspaceText(data, { sources: [], noteIds: [note.note.id] }, today)
  assert.match(selected, /Collect at noon/)
  assert.doesNotMatch(selected, /Visit exhibit|mail-fixture|mail\.[a-f0-9]{64}/)
})
