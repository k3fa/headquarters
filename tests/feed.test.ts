import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Activity, HQEvent, Post, Project, Task } from '../src/types'
import {
  activitiesForView,
  alreadyInFeed,
  attentionItems,
  byDay,
  defaultFilter,
  feedFilterFromTarget,
  feedFilterTarget,
  feedPostFromNote,
  postsForView,
  recentUpdates,
} from '../src/feed/model'

const today = '2026-03-09'
const post = (id: string, overrides: Partial<Post> = {}): Post => ({
  id,
  title: id,
  body: '',
  source: 'Journal',
  url: '',
  category: 'Personal',
  created: today + 'T10:00:00Z',
  comments: [],
  saved: false,
  hidden: false,
  read: false,
  ...overrides,
})
const ids = (rows: { id: string }[]) => rows.map((row) => row.id)

test('Feed separates hidden, saved, unread, and recent entries without mutating the source', () => {
  const posts = [
    post('read', { read: true, saved: true, created: today + 'T10:30:00Z' }),
    post('hidden', { hidden: true, saved: true }),
    post('old', { created: '2025-01-01T16:00:00Z' }),
    post('new', { saved: true }),
  ]
  assert.deepEqual(ids(postsForView(posts)), ['new', 'old', 'read'])
  assert.deepEqual(ids(postsForView(posts, { ...defaultFilter, tab: 'Latest' })), ['read', 'new', 'old'])
  assert.deepEqual(ids(postsForView(posts, { ...defaultFilter, tab: 'Saved' })), ['read', 'new'])
  assert.deepEqual(ids(postsForView(posts, { ...defaultFilter, hidden: true })), ['hidden'])
  assert.deepEqual(ids(posts), ['read', 'hidden', 'old', 'new'])
})

test('Feed preferences elevate chosen categories within each read group without hiding other posts', () => {
  const posts = [
    post('recent'),
    post('favorite-read', { category: 'Projects', read: true, created: today + 'T06:00:00Z' }),
    post('other-read', { read: true }),
    post('first', { category: 'Interests', created: today + 'T09:30:00Z' }),
    post('older', { category: 'Projects', created: today + 'T09:00:00Z' }),
    post('hidden', { category: 'Projects', hidden: true }),
  ]
  const preferred = ['Projects', 'Interests'] as const
  assert.deepEqual(ids(postsForView(posts, defaultFilter, '', preferred)), [
    'first',
    'older',
    'recent',
    'favorite-read',
    'other-read',
  ])
  assert.deepEqual(ids(postsForView(posts, defaultFilter, '', [])), ids(postsForView(posts)))
  assert.deepEqual(ids(posts), ['recent', 'favorite-read', 'other-read', 'first', 'older', 'hidden'])
})

test('Customizing For you preserves latest, saved, hidden, search and source filters', () => {
  const posts = [
    post('recent', { saved: true }),
    post('older', { saved: true, category: 'Interests', created: today + 'T09:30:00Z' }),
    post('hidden', { hidden: true }),
    post('hidden-favorite', { hidden: true, category: 'Interests', created: today + 'T09:00:00Z' }),
    post('elsewhere', { source: 'Elsewhere', category: 'Interests' }),
  ]
  const preferred = ['Interests'] as const
  for (const tab of ['Latest', 'Saved'] as const) {
    const filter = { ...defaultFilter, tab }
    assert.deepEqual(ids(postsForView(posts, filter, '', preferred)), ids(postsForView(posts, filter)))
  }
  assert.deepEqual(ids(postsForView(posts, { ...defaultFilter, hidden: true }, '', preferred)), [
    'hidden',
    'hidden-favorite',
  ])
  assert.deepEqual(ids(postsForView(posts, { ...defaultFilter, source: 'Journal' }, '', preferred)), [
    'older',
    'recent',
  ])
  assert.deepEqual(ids(postsForView(posts, defaultFilter, 'recent', preferred)), ['recent'])
  assert.deepEqual(ids(postsForView(posts, { ...defaultFilter, category: 'Personal' }, '', preferred)), [
    'recent',
  ])
})

test('Feed copies only the chosen note fields and detects exact duplicates, including hidden entries', () => {
  const note = {
    title: 'Café',
    text: '興味',
    updated: today + 'T06:00:00Z',
    source: 'Private filename.txt',
    id: 'not-the-post-id',
  }
  const copy = feedPostFromNote(note)
  assert.equal(copy.title, note.title)
  assert.equal(copy.body, note.text)
  assert.equal(copy.source, 'Notes')
  assert.equal(copy.category, 'Personal')
  assert.equal(copy.url, '')
  assert.equal(copy.hidden, false)
  assert.doesNotMatch(JSON.stringify(copy), /Private filename|not-the-post-id/)
  const copied = alreadyInFeed([{ ...copy, hidden: true }, post('other', { title: note.title })])
  assert.equal(copied(note), true)
  assert.equal(copied({ ...note, text: 'A new revision' }), false)
  assert.equal(copied({ ...note, title: 'A different note' }), false)
})

test('Feed searches source, text and private comments within category and source filters', () => {
  const posts = [
    post('a', {
      category: 'Interests',
      body: 'Café',
      comments: [{ id: 'c', created: today, text: 'Review' }],
    }),
    post('b', { category: 'Interests', body: 'cafe review', source: 'Other' }),
    post('c', { body: 'cafe review' }),
  ]
  assert.deepEqual(
    ids(
      postsForView(posts, { ...defaultFilter, category: 'Interests', source: 'Journal' }, ' REVIEW cafe  '),
    ),
    ['a'],
  )
  assert.deepEqual(ids(postsForView(posts, defaultFilter, 'cafe other')), ['b'])
})

test('Feed route filters round-trip without source names and degrade safely for invalid filters', () => {
  const posts = [post('a/1', { source: 'Private source' })]
  const filter = { ...defaultFilter, tab: 'Saved', category: 'Projects', source: 'Private source' } as const
  const target = feedFilterTarget(filter, posts)
  assert.doesNotMatch(target, /Private/)
  assert.deepEqual(feedFilterFromTarget(target, posts), filter)
  assert.deepEqual(feedFilterFromTarget('filter/view=bad&category=bad&source=bad', posts), defaultFilter)
  assert.equal(feedFilterFromTarget('unknown-id', posts), null)
  assert.equal(feedFilterTarget(defaultFilter, posts), '')
})

const task = (id: string, overrides: Partial<Task> = {}): Task => ({
  id,
  title: id,
  date: today,
  time: '',
  priority: false,
  status: 'Next',
  projectId: '',
  notes: '',
  url: '',
  ...overrides,
})
const emptyAttention = { tasks: [], projects: [], events: [], goals: [], dismissed: [] }

test('Attention prioritizes overdue items, skips completed and linked duplicates, and scopes dismissal to the issue', () => {
  const project: Project = {
    id: 'p',
    title: 'A project',
    color: 'blue',
    description: '',
    nextAction: '',
    url: '',
    milestones: [
      { id: '1', title: 'linked', date: today, taskId: 'due', done: false },
      { id: '2', title: 'open', date: today, done: false },
      { id: '3', title: 'finished', date: today, done: true },
    ],
  }
  const data = {
    ...emptyAttention,
    projects: [project],
    tasks: [
      task('due', { projectId: 'p', time: '10:30' }),
      task('late', { date: '2026-03-08' }),
      task('resolved', { status: 'Done', date: '2026-03-08' }),
      task('unplanned', { date: '' }),
      task('waiting', { date: '', status: 'Waiting', priority: true }),
    ],
  }
  const items = attentionItems(data, today)
  assert.deepEqual(
    items.map((item) => item.title),
    ['late', 'waiting', 'due', 'open'],
  )
  assert.equal(items[2].source, 'A project')
  const dismissed = { ...data, dismissed: [items[2].id] }
  assert.equal(attentionItems(dismissed, today).length, 3)
  assert.equal(attentionItems(dismissed, today, true).length, 4)
  assert.ok(
    attentionItems(dismissed, '2026-03-10').some((item) => item.title === 'due' && item.reason === 'Overdue'),
  )
})

const event = (id: string, time: string, duration: number, date = today): HQEvent => ({
  id,
  title: id,
  date,
  time,
  duration,
  location: '',
  color: 'blue',
  notes: '',
})

test('Attention merges overlapping chains, including overnight events, excluding adjoining and all-day events', () => {
  const events = [
    event('early', '00:10', 30),
    event('night', '23:50', 30, '2026-03-08'),
    event('later', '00:35', 30),
    event('adjacent', '01:05', 20),
    { ...event('all-day', '00:00', 1440), allDay: true },
    event('tomorrow', '00:10', 20, '2026-03-10'),
  ]
  const items = attentionItems({ ...emptyAttention, events }, today)
  assert.equal(items.length, 1)
  assert.equal(items[0].reason, 'Schedule conflict')
  assert.ok(items[0].link.kind === 'calendar')
  assert.deepEqual(ids(items[0].link.events), ['night', 'early', 'later'])
  assert.equal(attentionItems({ ...emptyAttention, events: events.reverse() }, today)[0].id, items[0].id)
})

test('A conflict starts at the second appointment and expires when the overlap ends', () => {
  const data = {
    ...emptyAttention,
    events: [
      event('early', '09:00', 30),
      event('late', '09:15', 60),
      event('adjacent', '10:15', 45),
      { ...event('all-day', '', 1440), allDay: true },
      event('tomorrow', '09:00', 45, '2026-03-10'),
      event('tomorrow too', '09:05', 15, '2026-03-10'),
    ],
  }
  const at = (minute: number) => attentionItems(data, today, false, minute)
  const future = at(9 * 60 + 14)[0]
  assert.equal(future.time, '09:15')
  assert.ok(future.link.kind === 'calendar' && !future.link.inProgress)
  const ongoing = at(9 * 60 + 15)[0]
  assert.ok(ongoing.link.kind === 'calendar' && ongoing.link.inProgress)
  assert.equal(ongoing.id, future.id)
  assert.deepEqual(at(9 * 60 + 30), [])
  assert.deepEqual(at(23 * 60 + 59), [])
})

test('An overnight chain drops finished events and stays dismissed as the overlap changes', () => {
  const data = {
    ...emptyAttention,
    events: [
      event('ended', '23:50', 30, '2026-03-08'),
      event('long', '23:30', 120, '2026-03-08'),
      event('next', '01:00', 60),
    ],
  }
  const first = attentionItems(data, today)[0]
  assert.equal(first.time, '00:00')
  assert.ok(first.link.kind === 'calendar' && first.link.inProgress)
  const dismissed = { ...data, dismissed: [first.id] }
  assert.deepEqual(attentionItems(dismissed, today, false, 20), [])
  const next = attentionItems(dismissed, today, true, 20)[0]
  assert.equal(next.id, first.id)
  assert.equal(next.time, '01:00')
  assert.ok(next.link.kind === 'calendar' && !next.link.inProgress)
  assert.deepEqual(ids(next.link.events), ['long', 'next'])
  assert.doesNotMatch(JSON.stringify(next), /ended/)
  assert.deepEqual(attentionItems(dismissed, today, true, 90), [])
  data.events[2].time = '01:15'
  assert.equal(attentionItems(dismissed, today, false, 20).length, 1)
})

test('Updates cover seven local dates while History remains searchable across the whole archive', () => {
  const activity = (id: string, page: Activity['page'], local: string): Activity => ({
    id,
    page,
    created: new Date(local).toISOString(),
    title: 'Edited ' + id,
  })
  const history = [
    activity('old', 'projects', '2026-03-02T23:59:59'),
    activity('first', 'feed', '2026-03-03T00:00:00'),
    activity('now', 'feed', today + 'T12:30:00'),
    activity('morning', 'projects', today + 'T08:30:00'),
    activity('future', 'feed', '2026-03-10T00:00:00'),
  ]
  const recent = recentUpdates({ history }, today)
  assert.deepEqual(ids(recent), ['now', 'morning', 'first'])
  assert.deepEqual([...byDay(recent).keys()], [today, '2026-03-03'])
  assert.deepEqual(ids(activitiesForView(history, 'projects', 'old')), ['old'])
  assert.deepEqual(ids(activitiesForView(history, 'feed', '2026-03-09')), ['now'])
  assert.deepEqual(ids(activitiesForView(history, '', 'edited PROJECTS')), ['morning', 'old'])
})

test('Attention preserves linked milestone deadlines and covers goals with no listed milestone', () => {
  const goals = [
    { id: 'a', title: 'A', date: today, milestones: [] },
    {
      id: 'b',
      title: 'B',
      date: today,
      milestones: [{ id: 'b-done', title: 'achieved', date: today, done: true }],
    },
    {
      id: 'c',
      title: 'C',
      date: today,
      milestones: [{ id: 'c-due', title: 'overdue stage', date: '2026-03-08', done: true, taskId: 'later' }],
    },
    {
      id: 'd',
      title: 'D',
      date: today,
      milestones: [{ id: 'd-done', title: 'completed', date: today, done: false, taskId: 'complete' }],
    },
  ]
  const tasks = [task('later', { date: '2026-03-10' }), task('complete', { status: 'Done' })]
  const items = attentionItems({ ...emptyAttention, goals, tasks }, today)
  assert.deepEqual(
    items.map((item) => item.title),
    ['overdue stage', 'A'],
  )
  assert.ok(items.every((item) => item.link.kind === 'leadership'))
})

test('A source filter only refers to sources still visible after hiding a post', () => {
  const posts = [post('a'), post('b')]
  const filter = { ...defaultFilter, source: 'Journal' }
  const target = feedFilterTarget(filter, posts)
  posts[0].hidden = true
  assert.deepEqual(feedFilterFromTarget(target, posts), filter)
  posts[1].hidden = true
  assert.deepEqual(feedFilterFromTarget(target, posts), defaultFilter)
})

test('Multiple conflicts keep bounded, stable dismissal keys and react to time changes', () => {
  const events = Array.from({ length: 100 }, (_, index) => event('x'.repeat(250) + index, '09:00', 15))
  const other = [event('first', '14:00', 45), event('second', '14:30', 30)]
  const data = { ...emptyAttention, events: [...events, ...other] }
  const items = attentionItems(data, today)
  assert.equal(items.length, 2)
  assert.ok(items.every((item) => item.id.length < 3000))
  const dismissed = { ...data, dismissed: [items[0].id] }
  assert.equal(attentionItems(dismissed, today).length, 1)
  events[0].time = '09:05'
  assert.equal(attentionItems(dismissed, today).length, 2)
})
