import { textSlice } from '../textSlice'
import type { CareerEntry, Data, Goal, Project, Task } from '../types'
import { searchKey } from '../searchKey'

export type Milestone = Project['milestones'][number]
export type TaskRef = { id: string; taskId?: string; done?: boolean }
export type Owner = { kind: 'project' | 'goal'; id: string }

export function taskRefs(data: Data, taskId?: string): TaskRef[] {
  const owners = [...data.projects, ...data.goals]
  const refs: TaskRef[] = [...owners, ...owners.flatMap((item) => item.milestones), ...data.entries]
  return taskId === undefined ? refs : refs.filter((ref) => ref.taskId === taskId)
}

export function getOwner(data: Data, owner: Owner): Project | Goal | undefined {
  return (owner.kind === 'project' ? data.projects : data.goals).find((item) => item.id === owner.id)
}

export function getLinkedTask(ref: TaskRef, tasks: readonly Task[]) {
  return ref.taskId ? tasks.find((task) => task.id === ref.taskId) : undefined
}

export function milestoneDone(item: Milestone, tasks: readonly Task[]) {
  const task = getLinkedTask(item, tasks)
  return task ? task.status === 'Done' : item.done
}

// Use the work plan as the single source of status while a link exists.
export function setMilestoneDone(item: Milestone, tasks: readonly Task[], done: boolean) {
  const task = getLinkedTask(item, tasks)
  if (task) task.status = done ? 'Done' : 'Next'
  item.done = done
}

/** Undo restores the exact workflow status, including Waiting or In progress.
 * A newer edit to the task or a different link must take precedence. */
export function toggleMilestone(data: Data, owner: Owner, id: string, done: boolean) {
  const item = getOwner(data, owner)?.milestones.find((step) => step.id === id)
  if (!item) return
  const previous = { done: item.done, taskId: item.taskId, status: getLinkedTask(item, data.tasks)?.status }
  setMilestoneDone(item, data.tasks, done)
  return (draft: Data) => {
    const current = getOwner(draft, owner)?.milestones.find((step) => step.id === id)
    if (!current || current.taskId !== previous.taskId || current.done !== done) return
    const task = getLinkedTask(current, draft.tasks)
    if (task && previous.status) {
      if (task.status !== (done ? 'Done' : 'Next')) return
      task.status = previous.status
    }
    current.done = previous.done
  }
}

export function unlinkTask(ref: TaskRef, tasks: readonly Task[]) {
  const task = getLinkedTask(ref, tasks)
  if (task && 'done' in ref) ref.done = task.status === 'Done'
  delete ref.taskId
}

export function progress(item: Project | Goal, tasks: readonly Task[]) {
  const total = item.milestones.length
  let completed = 0
  let first: Milestone | undefined
  for (const step of item.milestones) {
    if (milestoneDone(step, tasks)) completed++
    else if (!first || (step.date && (!first.date || step.date < first.date))) first = step
  }
  return {
    total,
    completed,
    next: first?.date || '',
    nextTitle: first?.title || '',
    complete: total > 0 && completed === total,
  }
}

export function removeProject(data: Data, id: string) {
  data.projects = data.projects.filter((item) => item.id !== id)
  for (const task of data.tasks) if (task.projectId === id) task.projectId = ''
}

export function removeGoal(data: Data, id: string) {
  data.goals = data.goals.filter((item) => item.id !== id)
  for (const entry of data.entries) if (entry.goalId === id) entry.goalId = ''
}

export function removeEntry(data: Data, id: string) {
  data.entries = data.entries.filter((item) => item.id !== id)
  for (const entry of data.entries) if (entry.parentId === id) delete entry.parentId
}

export function includesQuery(query: string, ...fields: string[]) {
  const needle = searchKey(query.trim())
  return !needle || fields.some((value) => searchKey(value).includes(needle))
}

export const categories = [
  'Experience',
  'Education',
  'Project',
  'Skill',
  'Certification',
  'Honor',
  'Press',
  'Publication',
  'Volunteer',
  'Other',
] as const

export type Suggestion = {
  key: string
  reason: string
  draft: Omit<CareerEntry, 'id'>
}

export function careerSuggestions(data: Data): Suggestion[] {
  const used = new Set(data.career.map((entry) => entry.title.trim().toLowerCase()))
  const dismissed = new Set(data.dismissed)
  const suggestions: Suggestion[] = []
  for (const item of [...data.projects, ...data.goals]) {
    const kind = 'description' in item ? 'project' : 'goal'
    const key = kind + ':' + item.id
    const title = item.title.trim()
    const normalized = title.toLowerCase()
    if (!title || used.has(normalized) || dismissed.has(key)) continue
    const { complete, total } = progress(item, data.tasks)
    if (!complete) continue
    used.add(normalized)
    const count = total === 1 ? '1 milestone' : total + ' milestones'
    suggestions.push({
      key,
      reason: 'You completed ' + count + ' for this ' + kind + '.',
      // A deadline is not a completion date. Only prefill verifiable facts.
      draft: {
        title,
        kind: kind === 'project' ? 'Project' : 'Other',
        organization: '',
        start: '',
        end: '',
        featured: false,
        url: '',
        summary: textSlice(item.milestones.map((m) => '• ' + m.title).join('\n'), 0, 20_000),
      },
    })
  }
  return suggestions
}

export function dismissSuggestion(data: Data, key: string) {
  data.dismissed = [key, ...data.dismissed.filter((item) => item !== key)].slice(0, 10000)
}
