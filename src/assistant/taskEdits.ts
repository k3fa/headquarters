import { z } from 'zod'
import type { Data, Task } from '../types'
import { validDate, validTime } from '../plan/logic'
import type { ContextSelection } from './context'

const date = z.string().refine(validDate)
const time = z.union([z.string().refine(validTime), z.literal('')])
const before = z
  .strictObject({
    status: z.enum(['Next', 'In progress', 'Waiting']),
    date: z.union([date, z.literal('')]),
    time,
  })
  .refine((item) => !item.time || !!item.date)
const title = z
  .string()
  .min(1)
  .max(500)
  .regex(/^[^\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069]+$/u)
  .refine((value) => !!value.trim())

/** Only user-visible review details may enter chat history or workspace exports. */
export const taskEdit = z.union([
  z.strictObject({ type: z.literal('complete'), title, before }),
  z
    .strictObject({ type: z.literal('reschedule'), title, before, date, time })
    .refine((item) => item.date !== item.before.date || item.time !== item.before.time),
])
export type TaskEdit = z.output<typeof taskEdit>
export function isEdit(action: { type: string }): action is TaskEdit {
  return action.type === 'complete' || action.type === 'reschedule'
}

// These short references refer only to positions in one request's task list.
// A reference supplied by the model is never used to look up a workspace record.
const taskRef = z.string().regex(/^T(?:[1-9]|1\d|2[0-5])$/)
export const taskWire = z.union([
  z.strictObject({ type: z.literal('complete'), taskRef }),
  z.strictObject({ type: z.literal('reschedule'), taskRef, date, time }),
])
export type RequestedTaskChange = z.output<typeof taskWire>

export function taskName(title: string) {
  return title.trim().normalize('NFC').toLowerCase()
}

export function selectedTasks(data: Data, scope: ContextSelection, provider: boolean): Task[] {
  const broad = scope.sources.includes('tasks')
  const ids = new Set(scope.taskIds)
  const open = data.tasks.filter((task) => task.status !== 'Done' && (broad || ids.has(task.id)))
  if (!provider) return open
  return open
    .sort((a, b) => Number(b.priority) - Number(a.priority) || (a.date || 'z').localeCompare(b.date || 'z'))
    .slice(0, 25)
}

// These objects never leave this page's memory. A restored or copied pending
// edit cannot reconstruct an approval from its title, ID or visible fields.
export function linkedItems(data: Data, taskId: string) {
  return [...data.projects, ...data.goals].flatMap((owner) => [
    ...(owner.taskId === taskId ? [owner.title] : []),
    ...owner.milestones
      .filter((step) => step.taskId === taskId)
      .map((step) => owner.title + ' · ' + step.title),
  ])
}

export type TaskRequest = {
  names: Set<string>
  linked: string[]
  task: Task
  scope: ContextSelection
  provider: boolean
  question: string
  action: TaskEdit
  wire: RequestedTaskChange
}
export type TaskApproval = TaskRequest & { chatId: string; index: number }

export function taskUnchanged(data: Data, request: TaskRequest) {
  const current = data.tasks.find((task) => task.id === request.task.id)
  if (!current || current.status === 'Done') return false
  if (
    request.action.type === 'complete' &&
    JSON.stringify(linkedItems(data, current.id)) !== JSON.stringify(request.linked)
  )
    return false
  // Compare even fields omitted from the preview (notes, links, project and priority).
  if ((Object.keys(request.task) as (keyof Task)[]).some((field) => current[field] !== request.task[field]))
    return false
  const matches = selectedTasks(data, request.scope, request.provider).filter((task) =>
    request.names.has(taskName(task.title)),
  )
  return matches.length === 1 && matches[0].id === current.id
}

export function approvalValid(
  data: Data,
  chatId: string,
  index: number,
  edit: TaskEdit,
  binding?: TaskApproval,
) {
  if (!binding || binding.chatId !== chatId || binding.index !== index) return false
  if (JSON.stringify(binding.action) !== JSON.stringify(edit)) return false
  const messages = data.chats.find((item) => item.id === chatId)?.messages
  const question = messages?.[index - 1]
  const response = messages?.[index]
  return (
    question?.role === 'user' &&
    question.content === binding.question &&
    response?.role === 'assistant' &&
    response.proposal?.state === 'pending' &&
    response.proposal.actions.length === 1 &&
    taskUnchanged(data, binding)
  )
}
