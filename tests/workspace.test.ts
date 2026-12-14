import assert from 'node:assert/strict'
import test from 'node:test'
import { milestoneDates } from '../src/workspace/planning'
import { empty } from '../src/sample'
import { readBackup } from '../src/validation'
import type { Data, Entry, Goal, Project, Task } from '../src/types'
import {
  careerSuggestions,
  milestoneDone,
  progress,
  removeEntry,
  removeGoal,
  removeProject,
  setMilestoneDone,
  taskRefs,
  toggleMilestone,
  unlinkTask,
} from '../src/workspace/logic'
import { leadershipMarkdown } from '../src/workspace/export'

test('reverse plans land on the deadline across leap days and daylight saving changes', () => {
  assert.deepEqual(milestoneDates('2028-03-04', 3, 2), ['2028-02-29', '2028-03-02', '2028-03-04'])
  assert.deepEqual(milestoneDates('2026-03-12', 3, 2), ['2026-03-08', '2026-03-10', '2026-03-12'])
  assert.deepEqual(milestoneDates('2026-11-15', 1, 5), ['2026-11-15'])
  assert.deepEqual(milestoneDates('2027-01-08', 3, 7), ['2026-12-25', '2027-01-01', '2027-01-08'])
})

test('reverse plans reject invalid dates, non-integer steps or intervals, and oversized requests', () => {
  assert.throws(() => milestoneDates('2026-02-29', 1, 1), RangeError)
  assert.throws(() => milestoneDates('', 1, 1), RangeError)
  assert.throws(() => milestoneDates('2026-02-28', 1.5, 2), RangeError)
  assert.throws(() => milestoneDates('2026-02-28', 3, 0), RangeError)
  assert.throws(() => milestoneDates('2026-02-28', 1e10, 2), RangeError)
  assert.throws(() => milestoneDates('0001-01-01', 2, 1), RangeError)
})

function fixture() {
  const task: Task = {
    id: 't',
    title: 'Review draft',
    date: '2026-12-14',
    time: '',
    status: 'Waiting',
    projectId: 'p',
    notes: 'Unrelated work plan notes',
    url: '',
    priority: false,
  }
  const project: Project = {
    id: 'p',
    title: 'Draft',
    color: 'blue',
    description: 'An internal project',
    nextAction: '',
    url: '',
    taskId: 't',
    milestones: [
      { id: 's', title: 'Review', date: '2026-12-14', done: true, taskId: 't' },
      { id: 's2', title: 'Write', date: '2026-12-07', done: true },
    ],
  }
  const goal: Goal = {
    id: 'g',
    title: 'Complete first draft',
    date: '2026-12-14',
    taskId: 't',
    milestones: [{ id: 'm', title: 'Review draft', date: '2026-12-14', done: false, taskId: 't' }],
  }
  const note: Entry = {
    id: 'n',
    title: 'Notebook',
    text: '<script>\n[link](https://example.com)',
    date: '2026-12-12',
    goalId: 'g',
    taskId: 't',
    nextAction: 'Ask for feedback',
  }
  const child: Entry = { ...note, id: 'n2', kind: 'Reflection', parentId: note.id, taskId: undefined }
  const data: Data = { ...empty(), tasks: [task], projects: [project], goals: [goal], entries: [note, child] }
  return { task, project, goal, note, child, data }
}

test('linked milestones derive progress from the task, propagate changes and retain completion on unlink', () => {
  const { task, project, goal, data } = fixture()
  const item = project.milestones[0]
  assert.deepEqual(progress(project, data.tasks), {
    total: 2,
    completed: 1,
    next: '2026-12-14',
    nextTitle: 'Review',
    complete: false,
  })
  assert.equal(taskRefs(data, task.id).length, 5)
  assert.equal(taskRefs(data).length, 7)
  setMilestoneDone(item, data.tasks, true)
  assert.equal(task.status, 'Done')
  assert.equal(progress(goal, data.tasks).complete, true)
  unlinkTask(goal.milestones[0], data.tasks)
  assert.equal(goal.milestones[0].done, true)
  assert.equal(goal.milestones[0].taskId, undefined)
  setMilestoneDone(item, data.tasks, false)
  assert.equal(task.status, 'Next')
  assert.equal(milestoneDone(goal.milestones[0], data.tasks), true)
})

test('deleting containers preserves independent tasks, entries and follow-ups', () => {
  const { task, project, goal, note, child, data } = fixture()
  removeProject(data, project.id)
  assert.equal(data.projects.length, 0)
  assert.equal(data.tasks[0].projectId, '')
  assert.equal(data.tasks[0].id, task.id)
  removeGoal(data, goal.id)
  assert.equal(data.entries.length, 2)
  assert.equal(child.goalId, '')
  removeEntry(data, note.id)
  assert.equal(child.parentId, undefined)
  assert.equal(data.entries.length, 1)
})

test('undo restores waiting status without overriding edits to a linked task', () => {
  const { data, task, project } = fixture()
  const owner = { kind: 'project' as const, id: project.id }
  const undo = toggleMilestone(data, owner, 's', true)
  assert.equal(task.status, 'Done')
  undo?.(data)
  assert.equal(task.status, 'Waiting')
  const undoAfterEdit = toggleMilestone(data, owner, 's', true)
  task.status = 'In progress'
  undoAfterEdit?.(data)
  assert.equal(task.status, 'In progress')
})

test('workspace backup round-trips cross-links and private notes locally', () => {
  const { data, task } = fixture()
  const saved = readBackup(JSON.stringify(data))
  assert.equal(taskRefs(saved, task.id).length, 5)
  assert.equal(saved.entries[1].parentId, saved.entries[0].id)
  assert.equal(saved.entries[0].text, data.entries[0].text)
  assert.equal(progress(saved.goals[0], saved.tasks).complete, false)
})

test('career suggestions require completed achievements and exclude existing and dismissed titles', () => {
  const { task, data } = fixture()
  assert.deepEqual(careerSuggestions(data), [])
  task.status = 'Done'
  const suggestions = careerSuggestions(data)
  assert.deepEqual(
    suggestions.map((item) => item.key),
    ['project:p', 'goal:g'],
  )
  assert.equal(suggestions[0].draft.start, '')
  assert.equal(suggestions[0].draft.end, '')
  assert.doesNotMatch(suggestions[0].draft.summary, /internal project/)
  data.career.push({ ...suggestions[0].draft, id: 'c', title: ' DRAFT ' })
  data.dismissed.push(suggestions[1].key)
  assert.deepEqual(careerSuggestions(data), [])
})

test('leadership export escapes text, shows linked progress and excludes other private content', () => {
  const { task, data } = fixture()
  task.status = 'Done'
  const md = leadershipMarkdown(data)
  assert.match(md, /- \[x\] Review draft/)
  assert.match(md, /Work plan · Review draft · Done · 2026-12-14/)
  assert.match(md, /Following up on “Notebook”/)
  assert.match(md, /Ask for feedback/)
  assert.doesNotMatch(md, /<script>|\[link\]\(|Unrelated work plan notes|An internal project/)
})
