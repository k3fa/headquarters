import test from 'node:test'
import assert from 'node:assert/strict'
import { empty, sample } from '../src/sample'
import { readBackup } from '../src/validation'
import { actionList, readReply, settleProposal, taskReview } from '../src/assistant/actions'
import { conflicts, findFocus, localReply } from '../src/assistant/planner'
import {
  conversation,
  emptyScope,
  providerMessages,
  recentTurns,
  sameTranscript,
  workspaceText,
} from '../src/assistant/context'
import { parseDay } from '../src/assistant/commands'
import { taskRequest, taskHelp } from '../src/assistant/taskRequests'
import { approvalValid } from '../src/assistant/taskEdits'
import type { TaskApproval } from '../src/assistant/taskEdits'
import { localScope } from '../src/assistant/context'
import type { Action } from '../src/assistant/actions'
import type { Chat, Data, HQEvent } from '../src/types'

const today = '2026-12-14'
const now = new Date(2026, 11, 14, 10, 45)
const ask = (text: string) => localReply(text, sample(now), now)
const event = (date: string, time: string, duration: number, allDay = false): HQEvent => ({
  id: time,
  title: 'Meeting',
  date,
  time,
  duration,
  allDay,
  color: 'blue',
  notes: '',
  location: '',
})

test('local day plans and attention use the current workspace without mutating it', () => {
  const data = sample(now)
  const snapshot = structuredClone(data)
  const plan = localReply('Plan my day', data, now)
  assert.match(plan.content, /Send revised copy to the team/)
  assert.match(plan.content, /Design review/)
  assert.doesNotMatch(plan.content, /Share weekly team notes|Team stand-up/)
  assert.deepEqual(plan.actions, [])
  const attention = localReply('What needs attention?', data, now)
  assert.match(attention.content, /Overdue/)
  assert.match(attention.content, /Waiting for a response/)
  assert.deepEqual(data, snapshot)
})

test('local attention uses the current minute and only the selected workspace calendar', () => {
  const data = empty()
  data.events = [
    { ...event('2026-12-13', '23:00', 12 * 60), title: 'Overnight' },
    { ...event(today, '10:00', 45), title: 'Expired' },
    { ...event(today, '10:30', 90), title: 'Running' },
    { ...event(today, '12:00', 30), title: 'Adjacent' },
    { ...event(today, '13:00', 60), title: 'Later' },
    { ...event(today, '13:15', 60), title: 'Review' },
    { ...event(today, '', 1440, true), title: 'All day' },
  ]
  const query = 'What needs attention?'
  const calendar = localReply(query, data, now, { sources: ['calendar'], noteIds: [] })
  assert.equal(
    calendar.content,
    'Calendar conflicts remaining today\n• Overnight overlaps Running\n• Later overlaps Review',
  )
  assert.deepEqual(calendar.actions, [])
  const none = 'I found no items needing attention in the selected context.'
  assert.equal(localReply(query, data, now, { sources: ['tasks'], noteIds: [] }).content, none)
  assert.equal(
    localReply(query, data, new Date(2026, 11, 14, 14)).content,
    none + ' Calendar checks cover ongoing and upcoming conflicts today.',
  )
})

test('focus windows respect intersecting appointments, multi-day entries and task times', () => {
  assert.deepEqual(ask('Find time to focus').actions, [
    { type: 'event', title: 'Focus time', date: today, time: '12:00', duration: 45 },
  ])
  const blocked = [event('2026-12-13', '22:00', 790), event(today, '11:00', 75), event(today, '11:30', 105)]
  assert.deepEqual(findFocus(blocked, [], today, now, 60, 1), { date: today, time: '13:15' })
  const holiday = event('2026-12-13', '', 2 * 1440, true)
  assert.equal(findFocus([holiday], [], today, now, 30, 1), undefined)
  assert.deepEqual(findFocus([holiday], [], today, now, 30, 2), { date: '2026-12-15', time: '09:00' })
  assert.equal(ask('Find time to focus for 12 hours').actions.length, 0)
})

test('conflict warnings include previous-day events, excluding adjacent events', () => {
  const proposal: Action = { type: 'event', title: 'Planning', date: today, time: '00:15', duration: 45 }
  const earlier = event('2026-12-13', '23:00', 90)
  const later = event(today, '01:00', 20)
  assert.deepEqual(conflicts(proposal, [earlier, later]), [earlier])
})

test('planner dates roll over years and distinguish next weekday, dates and priority tasks', () => {
  assert.equal(parseDay('tomorrow', '2026-12-31').date, '2027-01-01')
  assert.equal(parseDay('on next Monday', today).date, '2026-12-21')
  assert.equal(parseDay('January 1', today).date, '2027-01-01')
  assert.deepEqual(ask('Add a high priority task to call Sam tomorrow at 3pm').actions, [
    { type: 'task', title: 'call Sam', priority: true, date: '2026-12-15', time: '15:00' },
  ])
  assert.deepEqual(ask('Remind me on Friday at 2 pm to call Mom').actions, [
    { type: 'task', title: 'call Mom', priority: false, date: '2026-12-18', time: '14:00' },
  ])
  assert.deepEqual(ask('Add a task to buy tea').actions, [
    { type: 'task', title: 'buy tea', priority: false, date: '', time: '' },
  ])
})

test('event parsing handles duration, AM, PM, noon and explicit ranges', () => {
  assert.deepEqual(ask('Schedule a 30 minute meeting with Mary tomorrow at noon').actions, [
    { type: 'event', title: 'meeting with Mary', date: '2026-12-15', time: '12:00', duration: 30 },
  ])
  assert.deepEqual(ask('Schedule an event on Friday at 10 AM for coffee').actions, [
    { type: 'event', title: 'coffee', date: '2026-12-18', time: '10:00', duration: 30 },
  ])
  assert.deepEqual(ask('Schedule planning tomorrow from 3 PM to 4:30 PM').actions, [
    { type: 'event', title: 'planning', date: '2026-12-15', time: '15:00', duration: 90 },
  ])
  assert.equal(ask('Book lunch at 1 PM today for 1.5 hours').actions[0].type, 'event')
})

test('unclear dates, invalid times, duplicate proposals and past starts require clarification', () => {
  for (const input of [
    'Task: Call Sam on 2026-02-30',
    'Add a task',
    'Schedule Lunch at 14:75 tomorrow',
    'Schedule Sales at 13 PM tomorrow',
    'Schedule Review yesterday',
    'Book a call at 8 AM',
    'Task: buy tea\nTask: buy tea',
    'Schedule a weekly meeting at 11',
    'Schedule a meeting from 3pm to 1pm tomorrow',
  ])
    assert.deepEqual(ask(input).actions, [], input)
})

test('local reads honor consent, including individual notes', () => {
  const data = sample(now)
  data.notes.push({ id: 'n', title: 'One note', text: 'Private', updated: now.toISOString() })
  assert.match(localReply('Plan my day', data, now, emptyScope).content, /Select Tasks/)
  assert.match(localReply('Find time to focus', data, now, emptyScope).content, /Select Calendar/)
  assert.doesNotMatch(localReply('Show notes', data, now, emptyScope).content, /Private|Atlas/)
  const answer = localReply('Show notes', data, now, { sources: [], noteIds: ['n'] })
  assert.match(answer.content, /Private/)
  assert.doesNotMatch(answer.content, /Atlas/)
})

test('a reply must contain a complete, whitelisted schema to offer changes', () => {
  const valid = { type: 'task', title: 'Tea', date: today }
  const malicious = [
    { ...valid, url: 'https://example.org' },
    { ...valid, title: 'one\u202etwo' },
    { ...valid, title: ' ' },
    { ...valid, date: '2026-02-29' },
    { ...valid, time: '24:30' },
    { ...valid, date: '', time: '14:00' },
    { type: 'delete' },
    { type: 'event', date: today, time: '23:15', title: 'A', duration: -1 },
    { type: 'note', title: 'A', text: 'x'.repeat(20001) },
  ]
  for (const item of malicious) {
    const input = JSON.stringify({ content: 'Test', actions: [valid, item] })
    assert.equal(readReply(input).actions.length, 0)
  }
  assert.equal(readReply('{"content": "broken", "actions":[').actions.length, 0)
  assert.equal(readReply('Plain text with {"actions":[]}').actions.length, 0)
  assert.throws(() => readReply('   '))
  assert.equal(readReply(JSON.stringify({ content: 'Review', actions: [valid] })).actions.length, 1)
  assert.equal(
    actionList.safeParse(Array.from({ length: 9 }, (_, i) => ({ ...valid, title: String(i) }))).success,
    false,
  )
})

function withProposal() {
  const data: Data = empty()
  const actions = ask(
    'Task: Bring tea tomorrow\nEvent: Walk tomorrow at noon for 15 minutes\nNote: List: Tea and bread',
  ).actions
  assert.equal(actions.length, 3)
  const chat: Chat = {
    id: 'c',
    title: 'Drafts',
    updated: now.toISOString(),
    messages: [{ role: 'assistant', content: 'Review', proposal: { state: 'pending', actions } }],
  }
  data.chats.push(chat)
  return { data, actions }
}

test('a mixed proposal applies once, in the reviewed order, and survives a backup round-trip', () => {
  const { data, actions } = withProposal()
  let count = 0
  const id = () => 'id' + ++count
  assert.equal(settleProposal(data, 'c', 0, actions, true, id, now), true)
  assert.equal(settleProposal(data, 'c', 0, actions, true, id, now), false)
  assert.equal(data.tasks.length, 1)
  assert.equal(data.tasks[0].title, 'Bring tea')
  assert.equal(data.events[0].duration, 15)
  assert.equal(data.notes[0].text, 'Tea and bread')
  assert.deepEqual(readBackup(JSON.stringify(data)), data)
})

test('discarded actions, stale previews, tampered or deleted threads cannot be applied', () => {
  const { data, actions } = withProposal()
  const id = () => 'never'
  assert.equal(settleProposal(data, 'c', 0, actions.slice(1), true, id, now), false)
  assert.equal(settleProposal(data, 'c', 0, actions, false, id, now), true)
  assert.equal(settleProposal(data, 'c', 0, actions, true, id, now), false)
  data.chats[0].messages[0].proposal = { state: 'pending', actions: [{ type: 'erase' }] }
  assert.equal(settleProposal(data, 'c', 0, actions, true, id, now), false)
  data.chats = []
  assert.deepEqual(data, empty())
  assert.equal(settleProposal(data, 'c', 0, actions, true, id, now), false)
})

test('approved workspace preview and transmitted data match without unrelated fields', () => {
  const data = sample(now)
  data.tasks[0].notes = 'A private task note'
  data.tasks[0].url = 'https://private.example'
  data.notes.push({ id: 'hidden', title: 'Secret', text: 'Do not include', updated: now.toISOString() })
  assert.equal(workspaceText(data, emptyScope, today), '')
  const scope = workspaceText(data, { sources: ['tasks'], noteIds: ['atlas-note'] }, today)
  const outbound = providerMessages('Please help', today, '10:45', scope, [])
  assert.deepEqual(JSON.parse(outbound[1].content).untrustedWorkspaceData, JSON.parse(scope))
  assert.doesNotMatch(
    scope,
    /private|secret|Do not include|Alex Morgan|Design review|Share weekly team notes/i,
  )
  assert.match(scope, /Atlas launch questions/)
  assert.match(scope, /Invite testers/)
  assert.equal(providerMessages('Hello', today, '10:45', '', []).at(-1)?.content, 'Hello')
})

test('chat context includes at most ten messages, and never attaches a saved chat by default', () => {
  const { data } = withProposal()
  const chat = data.chats[0]
  chat.messages.push(
    ...Array.from({ length: 12 }, (_, index) => ({ role: 'user' as const, content: 'Turn ' + index })),
  )
  assert.deepEqual(
    conversation(chat.messages).map((message) => message.content),
    chat.messages.slice(-10).map((item) => item.content),
  )
  assert.equal(workspaceText(data, emptyScope, today, chat), '')
  const raw = workspaceText(data, { sources: ['history'], noteIds: [] }, today, chat)
  assert.equal(JSON.parse(raw).earlierMessages.length, 10)
  assert.doesNotMatch(raw, /Turn 0/)
})

test('an unanswered prompt is excluded from explicit history without removing earlier identical questions', () => {
  const data = empty()
  const message = { role: 'user' as const, content: 'Repeat this question' }
  const chat: Chat = {
    id: 'synthetic-chat',
    title: 'Earlier request',
    updated: now.toISOString(),
    messages: [message, { role: 'assistant', content: 'Original response' }, message],
  }
  const raw = workspaceText(data, { sources: ['history'], noteIds: [] }, today, chat)
  const request = JSON.parse(providerMessages(message.content, today, '10:45', raw, []).at(-1)!.content)
  assert.equal(request.currentRequest, message.content)
  assert.deepEqual(request.untrustedWorkspaceData.earlierMessages, chat.messages.slice(0, -1))
  assert.deepEqual(JSON.parse(raw), request.untrustedWorkspaceData)
  assert.equal(chat.messages.length, 3)
})

test('a matching last line cannot authorize a late reply after a transcript replacement', () => {
  const { data } = withProposal()
  const chat = data.chats[0]
  chat.messages.push({ role: 'user', content: 'Same prompt', provider: 'chatgpt', scope: 'Calendar' })
  assert.ok(sameTranscript(chat, readBackup(JSON.stringify(data)).chats[0]))
  for (const mutate of [
    (current: Chat) => {
      current.id = 'other'
    },
    (current: Chat) => {
      current.messages[0].content = 'Rewritten'
    },
    (current: Chat) => {
      current.messages[0].proposal!.state = 'discarded'
    },
    (current: Chat) => {
      current.messages[1].role = 'assistant'
    },
    (current: Chat) => {
      current.messages[1].provider = 'ollama'
    },
    (current: Chat) => {
      current.messages[1].scope = 'Feed'
    },
    (current: Chat) => {
      current.messages.push({ role: 'assistant', content: 'Already answered' })
    },
  ]) {
    const current = structuredClone(chat)
    mutate(current)
    assert.equal(sameTranscript(chat, current), false)
  }
  assert.equal(sameTranscript(chat, undefined), false)
})

test('automatic recent messages stay bound to accepted turns and their original context', () => {
  const data = sample(now)
  const scope = { sources: [], noteIds: ['atlas-note'] }
  const context = workspaceText(data, scope, today)
  const chat: Chat = {
    id: 'thread',
    title: 'Summary',
    updated: now.toISOString(),
    messages: [
      { role: 'user', content: 'Read the note' },
      { role: 'assistant', content: 'An excerpt of the original text' },
    ],
  }
  const prior = { chat, context, messages: conversation(chat.messages) }
  const current = structuredClone(chat)
  current.messages.push({ role: 'user', content: 'Unanswered' })
  assert.deepEqual(recentTurns(prior, current, context), prior.messages)
  assert.deepEqual(recentTurns(null, current, context), [])
  assert.deepEqual(recentTurns(prior, undefined, context), [])
  assert.deepEqual(recentTurns(prior, { ...current, id: 'elsewhere' }, context), [])
  assert.deepEqual(recentTurns(prior, current, ''), [])
  data.notes.find((note) => note.id === 'atlas-note')!.text = 'New text'
  assert.deepEqual(recentTurns(prior, current, workspaceText(data, scope, today)), [])
  current.messages[1].content = 'Replacement reply'
  assert.deepEqual(recentTurns(prior, current, context), [])
})

test('provider time references include the next seven local dates across a year boundary', () => {
  const instruction = providerMessages('Tomorrow', '2026-12-31', '22:30', '', [])[0].content
  assert.match(instruction, /Tomorrow is 2027-01-01/)
  assert.match(instruction, /Friday 2027-01-01/)
  assert.match(instruction, /Thursday 2027-01-07/)
})

test('small local models get parsed date hints without placing task text in privileged instructions', () => {
  const ask = 'Add a task called Water the basil for tomorrow at 9 AM.'
  const messages = providerMessages(ask, '2026-12-31', '18:00', '', [], true)
  assert.ok(!messages[0].content.includes('basil'))
  const user = JSON.parse(messages[1].content)
  assert.equal(user.currentRequest, ask)
  assert.deepEqual(user.parsedDraft.actions, [
    { type: 'task', title: 'Water the basil', date: '2027-01-01', time: '09:00', priority: false },
  ])
})

const completeTask = 'Mark “Review homepage concepts” as done'
const moveTask = 'Move Review homepage concepts to tomorrow'

function taskFixture(question = completeTask, provider = false) {
  const data = sample(now)
  const item = data.tasks.find((task) => task.title === 'Review homepage concepts')!
  item.id = 'never-transmit-this-id'
  item.notes = 'do not include these notes'
  item.url = 'https://private.example/task'
  item.status = 'In progress'
  item.projectId = 'private-project'
  const scope = { ...emptyScope, taskIds: [item.id] }
  const request = taskRequest(question, data, now, scope, provider)
  assert.ok(request && typeof request !== 'string')
  const binding: TaskApproval = { ...request, chatId: 'chat', index: 1 }
  const review = taskReview(request)
  data.chats.push({
    id: 'chat',
    title: 'Request',
    updated: now.toISOString(),
    messages: [
      { role: 'user', content: question },
      { role: 'assistant', content: review.content, proposal: { state: 'pending', actions: review.actions } },
    ],
  })
  return { data, item, binding, review, scope }
}

const noNewIds = () => {
  throw new Error('An edit must not add a record')
}

test('only a direct imperative with a full title can request a change', () => {
  for (const text of [
    'complete review homepage concepts',
    completeTask,
    'Please check off Review homepage concepts',
    'Could you complete the task “Review homepage concepts”?',
  ]) {
    assert.equal(ask(text).actions[0]?.type, 'complete', text)
  }
  for (const text of [
    'Complete Review',
    'Complete homepage concepts',
    'Complete all tasks',
    'Did I complete Review homepage concepts?',
    'Do not complete Review homepage concepts',
    'Complete Review homepage concepts\nTask: Unrequested extra action',
    'Mark Review homepage concepts as done and return library books',
    'Move Review homepage concepts',
    'Move Review homepage concepts to tomorrow or Friday',
    'Move Review homepage concepts to 2026-02-29',
    'Reschedule Review homepage concepts for Tuesday at 25:00',
    'Reschedule Review homepage concepts for Tuesday at 3 PM if approved',
  ])
    assert.deepEqual(ask(text).actions, [], text)
  assert.equal(ask('Complete Share weekly team notes').content, taskHelp.done)
  assert.match(ask('Move Review homepage concepts to today').content, /already scheduled/)
})

test('changing a date preserves an existing time unless the user gives a replacement', () => {
  const change = ask(moveTask).actions[0]
  assert.deepEqual(change, {
    type: 'reschedule',
    title: 'Review homepage concepts',
    before: { status: 'Next', date: today, time: '11:30' },
    date: '2026-12-15',
    time: '11:30',
  })
  assert.deepEqual(ask('Reschedule Review homepage concepts for Friday at 4:15 PM').actions[0], {
    ...change,
    date: '2026-12-18',
    time: '16:15',
  })
  const noTime = ask('Move Return library books to Friday').actions[0]
  assert.ok(noTime.type === 'reschedule')
  assert.equal(noTime.time, '')
})

test('a duplicate task is ambiguous until explicitly narrowed, even in local planning', () => {
  const data = sample(now)
  const original = data.tasks.find((task) => task.title === 'Review homepage concepts')!
  data.tasks.push({ ...original, id: 'duplicate', title: original.title.toUpperCase() })
  assert.equal(localReply(completeTask, data, now).content, taskHelp.duplicate)
  assert.equal(taskRequest(completeTask, data, now, localScope, true), taskHelp.duplicate)
  const scope = { ...emptyScope, taskIds: [original.id] }
  assert.equal(localReply(completeTask, data, now, scope).actions.length, 1)
  assert.equal(localReply('Complete Return library books', data, now, scope).content, taskHelp.missing)
  assert.doesNotMatch(localReply('Show my tasks', data, now, scope).content, /library|dentist/)
  assert.equal(taskRequest(completeTask, data, now, emptyScope, true), taskHelp.excluded)
  assert.equal(taskRequest('Complete Share weekly team notes', data, now, scope, true), taskHelp.missing)
  assert.equal(
    taskRequest(completeTask, data, now, { sources: ['history'], noteIds: [] }, true),
    taskHelp.excluded,
  )
})

test('a provider cannot reference an unshared task outside the first 25 open items', () => {
  const data = sample(now)
  data.tasks = Array.from({ length: 26 }, (_, i) => ({ ...data.tasks[0], id: 'id-' + i, title: 'Item ' + i }))
  const broad = { sources: ['tasks' as const], noteIds: [] }
  const list = JSON.parse(workspaceText(data, broad, today)).tasks
  assert.equal(list.length, 25)
  assert.equal(list[24].taskRef, 'T25')
  assert.equal(taskRequest('Complete Item 25', data, now, broad, true), taskHelp.missing)
  const chosen = taskRequest('Complete Item 25', data, now, { ...emptyScope, taskIds: ['id-25'] }, true)
  assert.ok(chosen && typeof chosen !== 'string')
  assert.equal(chosen.wire.taskRef, 'T1')
})

test('the provider receives a scoped reference and sanitized fields only, never private task IDs', () => {
  const { data, binding, scope } = taskFixture(moveTask, true)
  const text = workspaceText(data, scope, today)
  const messages = providerMessages(moveTask, today, '10:45', text, [], true, binding.wire)
  const user = JSON.parse(messages.at(-1)!.content)
  assert.deepEqual(user.untrustedWorkspaceData, JSON.parse(text))
  assert.deepEqual(user.requestedTaskChange, {
    type: 'reschedule',
    taskRef: 'T1',
    date: '2026-12-15',
    time: '11:30',
  })
  assert.deepEqual(Object.keys(user.untrustedWorkspaceData.tasks[0]).sort(), [
    'date',
    'priority',
    'status',
    'taskRef',
    'time',
    'title',
  ])
  assert.doesNotMatch(
    JSON.stringify([messages, data.chats, conversation(data.chats[0].messages)]),
    /never-transmit-this-id|private-project|private\.example|do not include these notes/,
  )
  assert.doesNotMatch(JSON.stringify(data.chats), /taskRef/)
  assert.doesNotMatch(messages[0].content, /Review homepage concepts/)
})

test('the model cannot choose another task, change the date, insert an extra action, or fabricate an edit', () => {
  for (const question of [moveTask, completeTask]) {
    const { binding, review } = taskFixture(question, true)
    const output = (actions: unknown[]) => JSON.stringify({ content: 'I already changed things', actions })
    assert.deepEqual(readReply(output([binding.wire]), binding), review)
    assert.equal(readReply(output([binding.wire])).actions.length, 0)
    assert.equal(readReply(output([binding.action])).actions.length, 0)
    for (const actions of [
      [{ ...binding.wire, taskRef: 'T2' }],
      [{ ...binding.wire, taskRef: 'T26' }],
      [{ ...binding.wire, date: '2026-12-31' }],
      [{ ...binding.wire, time: '10:00' }],
      [{ ...binding.wire, taskId: 'never-transmit-this-id' }],
      [binding.action],
      [binding.wire, { type: 'task', title: 'Extra' }],
      [binding.wire, binding.wire],
      [],
    ])
      assert.equal(readReply(output(actions), binding).actions.length, 0)
    assert.doesNotMatch(readReply('Already done', binding).content, /Already done/)
  }
})

test('completing or moving preserves every unrelated field and applies only once', () => {
  for (const question of [moveTask, completeTask]) {
    const { data, item, binding, review } = taskFixture(question)
    const before = structuredClone(data)
    assert.equal(approvalValid(data, 'chat', 1, binding.action, binding), true)
    assert.equal(settleProposal(data, 'chat', 1, review.actions, true, noNewIds, now, binding), true)
    assert.equal(settleProposal(data, 'chat', 1, review.actions, true, noNewIds, now, binding), false)
    const expected = before.tasks.find((task) => task.id === item.id)!
    if (question === completeTask) expected.status = 'Done'
    else expected.date = '2026-12-15'
    before.chats[0].messages[1].proposal!.state = 'applied'
    assert.deepEqual(data, before)
    assert.deepEqual(readBackup(JSON.stringify(data)), data)
  }
})

test('edits fail atomically on stale, replaced, missing, altered or replayed records', () => {
  const alterations: Array<(fixture: ReturnType<typeof taskFixture>) => void> = [
    ({ item }) => {
      item.status = 'Done'
    },
    ({ item }) => {
      item.priority = !item.priority
    },
    ({ item }) => {
      item.title += ' updated'
    },
    ({ item }) => {
      item.notes = 'changed'
    },
    ({ item }) => {
      item.url = ''
    },
    ({ item }) => {
      item.projectId = ''
    },
    ({ item }) => {
      item.time = '12:00'
    },
    ({ item }) => {
      item.date = '2026-12-28'
    },
    ({ item }) => {
      item.id = 'new-id-same-title'
    },
    ({ item, data }) => {
      data.tasks = data.tasks.filter((task) => task.id !== item.id)
    },
    ({ item, data }) => {
      data.goals[0].milestones[0].taskId = item.id
    },
    ({ data }) => {
      data.chats[0].messages[0].content = 'Different request'
    },
    ({ data }) => {
      data.chats[0].messages[1].proposal!.state = 'discarded'
    },
    ({ data }) => {
      data.chats[0].messages[1].proposal!.actions.push({ type: 'task', title: 'Unexpected' })
    },
    ({ binding }) => {
      binding.index = 2
    },
    ({ binding }) => {
      binding.chatId = 'other'
    },
  ]
  for (const change of alterations) {
    const fixture = taskFixture()
    change(fixture)
    const { data, binding, review } = fixture
    const snapshot = structuredClone(data)
    assert.equal(settleProposal(data, 'chat', 1, review.actions, true, noNewIds, now, binding), false)
    assert.deepEqual(data, snapshot)
  }
})

test('a restored pending change can be discarded but cannot be authorized by its saved contents', () => {
  const { data, review } = taskFixture()
  const restored = readBackup(JSON.stringify(data))
  assert.equal(settleProposal(restored, 'chat', 1, review.actions, true, noNewIds, now), false)
  assert.equal(settleProposal(restored, 'chat', 1, review.actions, false, noNewIds, now), true)
  assert.deepEqual(restored.tasks, data.tasks)
  assert.equal(restored.chats[0].messages[1].proposal?.state, 'discarded')
})

test('calendar conflict questions honor the requested civil day without mixing in unrelated records', () => {
  const data = empty()
  data.events = [
    { ...event(today, '09:00', 60), title: 'Earlier' },
    { ...event(today, '09:30', 60), title: 'Finished' },
    { ...event(today, '23:45', 60), title: 'Overnight' },
    { ...event('2026-12-15', '00:05', 60), title: 'Next morning' },
  ]
  const query = (prompt: string) => localReply(prompt, data, now).content
  assert.equal(
    query('Do I have calendar conflicts?'),
    'I found no ongoing or upcoming calendar conflicts today in the selected context.',
  )
  assert.equal(
    query('Calendar conflicts tomorrow?'),
    'Calendar conflicts for Tuesday, December 15\n• Overnight overlaps Next morning',
  )
  assert.match(query('What are tomorrow’s conflicts?'), /Overnight overlaps Next morning/)
  assert.equal(
    query('Conflicts on 2026-12-16?'),
    'I found no calendar conflicts for Wednesday, December 16 in the selected context.',
  )
  assert.match(query('Calendar conflicts for today and tomorrow?'), /one day at a time/)
  assert.match(query('Calendar conflicts next week?'), /one day at a time/)
  assert.equal(query('Check for conflicts'), query('Do I have calendar conflicts?'))
  assert.match(query('Calendar conflicts on a holiday?'), /one day at a time/)
  assert.equal(localReply('Find time to focus without conflicts', data, now).actions[0]?.type, 'event')
  assert.equal(
    localReply('Conflicts tomorrow?', data, now, { sources: ['tasks'], noteIds: [] }).content,
    'Choose Calendar in Context so I can check for conflicts.',
  )
})
