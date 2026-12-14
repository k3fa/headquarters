import type { Data } from '../types'
import { validDate, validTime } from '../plan/logic'
import { dateKey, displayTime } from '../utils'
import { parseClock, parseDay, readableDate } from './commands'
import type { ContextSelection } from './context'
import { linkedItems, selectedTasks, taskEdit, taskName } from './taskEdits'
import type { TaskRequest } from './taskEdits'

export const taskHelp = {
  excluded: 'Choose a task in Context before asking me to change it.',
  duplicate: 'I found more than one matching task. Choose one in Context, then ask again.',
  missing: 'I couldn’t find that task in the selected context. Check the title or choose a task.',
  done: 'That task is already complete.',
  schedule: 'Give a date and an optional time. Try “Move Buy groceries to tomorrow at 2 PM”.',
  single: 'Ask me to change one task at a time, using its full title.',
}

export function when(date: string, time: string) {
  return (date ? readableDate(date) : 'No due date') + ' · ' + (time ? displayTime(time) : 'No time')
}

// Accept a short list of explicit imperatives only. No matching on substrings
// inside a quoted note, a question about past work, or an earlier conversation.
function parseEdit(input: string, today: string) {
  const text = input
    .trim()
    .replace(/^(?:please\s+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?/i, '')
    .replace(/[.?!]$/, '')
    .trim()
  const complete =
    text.match(/^(?:complete|finish|check off|mark (?:as )?(?:done|complete))\s*:?\s+(.+)$/i) ??
    text.match(/^mark\s+(.+?)\s+(?:as\s+)?(?:done|complete|completed|finished)$/i)
  if (complete) return { type: 'complete' as const, rawTitle: complete[1] }
  const move = text.match(
    /^(?:reschedule|move|postpone|defer|push back|(?:set|change) (?:the )?due date (?:for|of))\s+(.+)$/i,
  )
  if (!move) return null
  const body = move[1].trim()
  // Parse only a complete, trailing date and clock. The title itself may
  // contain weekdays, other dates, the word "to" or numbers.
  const pieces = body.split(/\s+/)
  for (let i = Math.max(1, pieces.length - 10); i < pieces.length; i++) {
    const suffix = pieces.slice(i).join(' ')
    const day = parseDay(suffix, today)
    if (!day.token || !suffix.startsWith(day.token)) continue
    if (!validDate(day.date)) return taskHelp.schedule
    const tail = suffix
      .slice(day.token.length)
      .trim()
      .replace(/^,?\s*(?:at|by)\s+/i, '')
    const clock = parseClock(tail)
    if (tail && (tail !== clock.token || !validTime(clock.time))) continue
    const rawTitle = pieces
      .slice(0, i)
      .join(' ')
      .replace(/\s+(?:to|for|until|on)$/i, '')
      .trim()
    return { type: 'reschedule' as const, rawTitle, date: day.date, time: clock.time }
  }
  return taskHelp.schedule
}

function titles(raw: string) {
  const clean = raw.trim().replace(/^(?:(?:the|my)\s+)?task(?:\s+(?:called|named))?(?:\s*:\s*|\s+)/i, '')
  const unquote = (text: string) => text.replace(/^(?:"(.+)"|“(.+)”|'(.+)'|‘(.+)’)$/u, '$1$2$3$4')
  return new Set([taskName(unquote(raw.trim())), taskName(unquote(clean))])
}

/** Resolve once using this turn's task selection. null means ordinary chat.
 * A string is a local correction, with no outgoing request and no authority. */
export function taskRequest(
  question: string,
  data: Data,
  now: Date,
  scope: ContextSelection,
  provider: boolean,
): TaskRequest | string | null {
  if (question.includes('\n')) {
    if (question.split(/\r?\n/).some((line) => parseEdit(line, dateKey(now)))) return taskHelp.single
    return null
  }
  const parsed = parseEdit(question, dateKey(now))
  if (!parsed) return null
  if (!scope.sources.includes('tasks') && !scope.taskIds?.length) return taskHelp.excluded
  if (typeof parsed === 'string') return parsed
  const names = titles(parsed.rawTitle)
  const list = selectedTasks(data, scope, provider)
  const matches = list.filter((item) => names.has(taskName(item.title)))
  if (matches.length > 1) return taskHelp.duplicate
  if (!matches.length) {
    const done = data.tasks.some(
      (task) =>
        task.status === 'Done' &&
        ((!provider && scope.sources.includes('tasks')) || scope.taskIds?.includes(task.id)) &&
        names.has(taskName(task.title)),
    )
    return done ? taskHelp.done : taskHelp.missing
  }

  const item = matches[0]
  const taskRef = 'T' + (list.indexOf(item) + 1)
  const before = { date: item.date, time: item.time, status: item.status }
  const after = parsed.type === 'reschedule' ? { date: parsed.date, time: parsed.time || item.time } : {}
  if (parsed.type === 'reschedule' && after.date === item.date && after.time === item.time) {
    return 'That task is already scheduled for ' + when(item.date, item.time) + '.'
  }
  const checked = taskEdit.safeParse({ type: parsed.type, title: item.title, before, ...after })
  if (!checked.success) return taskHelp.single
  const action = checked.data
  const wire =
    action.type === 'complete'
      ? { type: action.type, taskRef }
      : { type: action.type, taskRef, date: action.date, time: action.time }
  const linked = action.type === 'complete' ? linkedItems(data, item.id) : []
  return { linked, names, task: { ...item }, scope: structuredClone(scope), provider, question, action, wire }
}
