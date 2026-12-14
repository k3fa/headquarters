import { z } from 'zod'
import { parseBackupJson } from './backupJson'
import type { Data } from './types'
import { pageNames, safeUrl } from './utils'

const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-z0-9._:-]+$/i)
const text = z.string().max(100000)
const title = z.string().trim().min(1).max(500)
const short = z.string().max(3000)
const date = z.iso.date()
const maybeDate = date.or(z.literal(''))
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^$/)
const instant = z.iso.datetime({ offset: true })
const url = short.refine((s) => !s || !!safeUrl(s))
const color = z.enum(['blue', 'orange', 'green', 'rose', 'violet'])
const entity = { id, title }
const taskId = id.optional()
const done = z.boolean()
const reference = id.or(z.literal(''))
const month = z.string().regex(/^(?:\d{4}(?:-(?:0[1-9]|1[0-2])(?:-\d{2})?)?)?$/)
const list = <T extends z.ZodType<{ id: string }>>(item: T) =>
  z
    .array(item)
    .max(10000)
    .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, 'Duplicate record identifier')
const milestones = list(z.object({ ...entity, taskId, date: maybeDate, done }))
const roles = z.enum(['assistant', 'user'])
const chatLine = z.object({
  role: roles,
  content: text,
  provider: z.enum(['local', 'chatgpt', 'openrouter', 'ollama']).optional(),
  scope: short.optional(),
  proposal: z
    .object({ state: z.enum(['pending', 'applied', 'discarded']), actions: z.array(z.unknown()).max(100) })
    .optional(),
})
const schema = z.object({
  version: z.literal(1),
  sample: z.boolean(),
  setupStep: z.enum(['profile', 'provider', 'data', 'feed']).optional(),
  setupReview: z.literal(true).optional(),
  feedPreferences: z
    .array(z.enum(['Personal', 'Projects', 'Interests']))
    .max(3)
    .refine((items) => new Set(items).size === items.length)
    .optional(),
  theme: z.enum(['system', 'light', 'dark']),
  profile: z.object({ name: short, headline: short, bio: text, location: short, url }),
  tasks: list(
    z.object({
      ...entity,
      date: maybeDate,
      time,
      priority: done,
      status: z.enum(['Next', 'In progress', 'Waiting', 'Done']),
      projectId: reference,
      notes: text,
      url,
    }),
  ),
  events: list(
    z
      .object({
        ...entity,
        date,
        time,
        duration: z.number().int().min(1).max(527040),
        color,
        location: short,
        notes: text,
        uid: short.optional(),
        allDay: done.optional(),
      })
      .refine((e) => e.allDay || !!e.time),
  ),
  projects: list(
    z.object({ ...entity, taskId, color, description: text, nextAction: text, url, milestones }),
  ),
  notes: list(z.object({ ...entity, text, updated: instant, source: short.optional() })),
  posts: list(
    z.object({
      ...entity,
      body: text,
      source: short,
      url,
      category: z.enum(['Personal', 'Interests', 'Projects']),
      created: instant,
      saved: done,
      hidden: done,
      read: done,
      comments: list(z.object({ id, text, created: instant })),
    }),
  ),
  career: list(
    z.object({
      ...entity,
      kind: short,
      organization: short,
      summary: text,
      start: month,
      end: month,
      featured: done,
      url,
    }),
  ),
  dismissed: z.array(short).max(10000),
  goals: list(z.object({ ...entity, date: maybeDate, milestones, taskId })),
  entries: list(
    z.object({
      ...entity,
      kind: z.enum(['Reflection', 'Note']).optional(),
      taskId,
      text,
      date,
      goalId: reference,
      nextAction: text,
      parentId: short.optional(),
    }),
  ),
  history: list(
    z.object({
      ...entity,
      created: instant,
      page: z.enum(Object.keys(pageNames) as [keyof typeof pageNames, ...(keyof typeof pageNames)[]]),
      read: done.optional(),
    }),
  ),
  chats: list(z.object({ ...entity, updated: instant, messages: z.array(chatLine).max(5000) })),
})

export const workspaceLimit = 4_000_000
const markerPattern = /^(reset|restore):[a-f0-9-]{36}$/
function markerSize(generation: string) {
  // The generation is internal. It adds one comma plus a single JSON field.
  return generation ? JSON.stringify({ workspaceGeneration: generation }).length - 1 : 0
}
const maxMarkerSize = markerSize('restore:' + '0'.repeat(36))
const tooLarge = 'This backup is too large for this workspace.'
export class WorkspaceLimitError extends Error {}

function validateData(parsed: unknown): Data {
  const result = schema.safeParse(parsed)
  if (result.success) return result.data
  const issue = result.error.issues[0]
  if (issue.code === 'too_big' && issue.origin === 'array') {
    const collection = String(issue.path.at(-1))
    const labels: Record<string, string> = {
      history: 'history entries',
      entries: 'notebook entries',
      career: 'career entries',
      dismissed: 'dismissed items',
    }
    const items = labels[collection] ?? collection
    throw new WorkspaceLimitError(
      'This workspace exceeds the limit of ' +
        issue.maximum.toLocaleString('en-US') +
        ' ' +
        items +
        '. Export a copy before closing this tab, then remove excess ' +
        items +
        ' and try saving again.',
    )
  }
  const field = String(issue.path[0] ?? '')
  throw new Error(
    'This is not a valid Headquarters backup.' + (field ? ' Check the ' + field + ' section.' : ''),
  )
}

// Both normal exports and browser saves must be readable by the same schema.
// Reserve an allowance only for a well-formed internal generation marker.
export function serializeWorkspace(data: Data, generation = '') {
  const checked = validateData(data)
  const raw = JSON.stringify(generation ? { ...checked, workspaceGeneration: generation } : checked)
  if (raw.length > workspaceLimit + markerSize(generation))
    throw new WorkspaceLimitError(
      'This workspace exceeds the 4,000,000 UTF-16 code unit limit. Export a copy before closing this tab, then reduce the workspace size and try saving again.',
    )
  return raw
}

export function readWorkspace(raw: string) {
  if (raw.length > workspaceLimit + maxMarkerSize) throw new Error(tooLarge)
  const parsed = JSON.parse(raw)
  const marker = parsed?.workspaceGeneration
  const generation = typeof marker === 'string' && markerPattern.test(marker) ? marker : ''
  if (raw.length > workspaceLimit + markerSize(generation)) throw new Error(tooLarge)
  return { data: validateData(parsed), generation }
}

export function backupData(parsed: unknown, length: number): Data {
  if (length > workspaceLimit) throw new Error(tooLarge)
  try {
    return validateData(parsed)
  } catch (reason) {
    // The selected file hasn't been applied. Recovery instructions only
    // make sense for edited records that are already in memory.
    if (reason instanceof WorkspaceLimitError) throw new Error(tooLarge)
    throw reason
  }
}
export function readBackup(raw: string): Data {
  if (raw.length > workspaceLimit) throw new Error(tooLarge)
  return backupData(parseBackupJson(raw), raw.length)
}
