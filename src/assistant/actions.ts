import { textSlice } from '../textSlice'
import { z } from 'zod'
import type { Data } from '../types'
import { approvalValid, isEdit, taskEdit, taskWire } from './taskEdits'
import type { TaskApproval, TaskRequest } from './taskEdits'

const date = z.iso.date().refine((value) => !value.startsWith('0000'))
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
// Review text and saved text must agree. Exclude invisible direction changes
// that could disguise the title, time or contents in the approval preview.
const readable = /^[^\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]+$/u
const title = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(readable)
  .regex(/^[^\r\n\t]+$/)
const task = z
  .strictObject({
    type: z.literal('task'),
    title,
    date: z.union([date, z.literal('')]).default(''),
    time: z.union([time, z.literal('')]).default(''),
    priority: z.boolean().default(false),
  })
  .refine((value) => !value.time || !!value.date)
const event = z.strictObject({
  type: z.literal('event'),
  title,
  date,
  time,
  duration: z.number().int().min(1).max(1440),
})
const note = z.strictObject({
  type: z.literal('note'),
  title,
  text: z.string().trim().min(1).max(20_000).regex(readable),
})

export const actionList = z
  .array(z.union([task, event, note, taskEdit]))
  .refine((actions) => actions.length === 1 || !actions.some(isEdit))
  .max(8)
  .refine((actions) => new Set(actions.map((action) => JSON.stringify(action))).size === actions.length)
export type Action = z.output<typeof actionList>[number]
export type Reply = { content: string; actions: Action[] }

export function reply(content: string, actions: Action[] = []): Reply {
  return { content, actions }
}

const outputSchema = z.strictObject({
  content: z.string().trim().min(1).max(40_000),
  actions: actionList.refine((actions) => !actions.some(isEdit)).default([]),
})

const editResponse = z.strictObject({
  content: z.string().trim().min(1).max(40_000),
  actions: z.tuple([taskWire]),
})

export function taskReview(request: TaskRequest) {
  return reply('Review this change before applying it.', [structuredClone(request.action)])
}

/** Only one complete, valid response may propose actions. Never salvage isolated JSON fragments. */
export function readReply(raw: string, request?: TaskRequest): Reply {
  const text = raw
    .trim()
    .replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1')
    .trim()
  if (!text) throw new Error('The provider sent an empty reply. Please try again.')
  if (request) {
    try {
      const result = editResponse.safeParse(JSON.parse(text))
      if (result.success && JSON.stringify(result.data.actions[0]) === JSON.stringify(request.wire)) {
        // Show the app's trusted review details, never a model-supplied title or claim of completion.
        return taskReview(request)
      }
    } catch {
      /* Invalid provider output cannot authorize a different change. */
    }
    return reply('I couldn’t verify that task change. Nothing was applied. Please try again.')
  }
  if (!text.startsWith('{') && !text.startsWith('[')) return reply(textSlice(text, 0, 40_000))
  try {
    const result = outputSchema.safeParse(JSON.parse(text))
    if (result.success) return result.data
  } catch {
    // Truncated, malformed or unrecognized output must never enable the Apply button.
  }
  return reply(
    'I couldn’t verify that reply. Nothing was changed. Ask me to try again with a simpler request.',
  )
}

/** Apply in the same workspace transaction as the review state. A repeated
 * click, stale dialog, deleted thread or changed backup cannot replay it. */
export function settleProposal(
  data: Data,
  chatId: string,
  index: number,
  expected: Action[],
  apply: boolean,
  makeId: () => string,
  now: Date,
  binding?: TaskApproval,
): boolean {
  const thread = data.chats.find((chat) => chat.id === chatId)
  const message = thread?.messages[index]
  const proposal = message?.proposal
  if (!thread || message?.role !== 'assistant' || !proposal || proposal.state !== 'pending') return false
  const checked = actionList.safeParse(proposal.actions)
  if (!checked.success || !checked.data.length || JSON.stringify(checked.data) !== JSON.stringify(expected))
    return false
  const updated = now.toISOString()
  if (apply) {
    for (const action of checked.data) {
      if (isEdit(action)) {
        if (!binding || !approvalValid(data, chatId, index, action, binding)) return false
        const target = data.tasks.find((item) => item.id === binding.task.id)!
        if (action.type === 'complete') target.status = 'Done'
        else {
          target.date = action.date
          target.time = action.time
        }
        continue
      }
      const id = makeId()
      if (action.type === 'task') {
        data.tasks.push({
          id,
          title: action.title,
          date: action.date,
          time: action.time,
          priority: action.priority,
          status: 'Next',
          notes: '',
          url: '',
          projectId: '',
        })
      } else if (action.type === 'event') {
        data.events.push({
          id,
          title: action.title,
          date: action.date,
          time: action.time,
          duration: action.duration,
          color: 'blue',
          location: '',
          notes: '',
        })
      } else {
        data.notes.unshift({ id, title: action.title, text: action.text, updated })
      }
    }
  }
  thread.updated = updated
  proposal.state = apply ? 'applied' : 'discarded'
  return true
}
