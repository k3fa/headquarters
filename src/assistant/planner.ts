import { textSlice } from '../textSlice'
import type { Data, HQEvent, Task } from '../types'
import { addDays, asDate, dateKey, displayTime } from '../utils'
import {
  currentMinute,
  eventInterval,
  eventsOn,
  isOverdue,
  minutes,
  remainingConflicts,
  timedSlotsOn,
  timeOf,
  validDate,
} from '../plan/logic'
import type { Action, Reply } from './actions'
import { reply, taskReview } from './actions'
import { selectedTasks } from './taskEdits'
import { taskRequest } from './taskRequests'
import { commandReply, parseDay, parseLength, readableDate } from './commands'
import { localScope, selectedNotes, sources } from './context'
import type { ContextSelection, Source } from './context'

const list = (items: string[], max = 6) =>
  items
    .slice(0, max)
    .map((item) => '• ' + item)
    .join('\n') + (items.length > max ? '\n… and ' + (items.length - max) + ' more' : '')
const missing = (source: Source) =>
  reply('Select ' + sources[source] + ' under Add context to include it in my answer.')
const byRank = (a: Task, b: Task) =>
  Number(b.priority) - Number(a.priority) ||
  (a.date || 'z').localeCompare(b.date || 'z') ||
  (a.time || 'z').localeCompare(b.time || 'z')
const taskLine = (task: Task) =>
  [
    task.title,
    task.date ? readableDate(task.date) : '',
    task.time ? displayTime(task.time) : '',
    task.status === 'Waiting' ? 'Waiting' : '',
  ]
    .filter(Boolean)
    .join(' · ')

export function conflicts(action: Action, events: HQEvent[]) {
  if (action.type !== 'event') return []
  const start = minutes(action.time)
  return events.filter((event) => {
    const other = eventInterval(event, action.date)
    return start < other.end && start + action.duration > other.start
  })
}

/** Offer the first full quarter-hour slot in a 9–5 window. Tasks with an
 * explicit time reserve 30 minutes. All-day entries block the whole day. */
export function findFocus(
  events: HQEvent[],
  tasks: Task[],
  date: string,
  now: Date,
  duration: number,
  days: number,
) {
  for (let offset = 0; offset < days; offset++) {
    const day = addDays(date, offset)
    if (day < dateKey(now)) continue
    const occupied = [
      ...eventsOn(events, day).map((event) => eventInterval(event, day)),
      ...tasks
        .filter((task) => task.status !== 'Done' && task.time && task.date === day)
        .map((task) => ({ start: minutes(task.time), end: minutes(task.time) + 30 })),
    ].sort((a, b) => a.start - b.start)
    const roundUp = (value: number) => Math.ceil(value / 15) * 15
    const earliest = currentMinute(now) + (now.getSeconds() || now.getMilliseconds() ? 1 : 0)
    let start = Math.max(9 * 60, day === dateKey(now) ? roundUp(earliest) : 0)
    for (const block of occupied) {
      if (start + duration <= block.start) break
      start = Math.max(start, roundUp(block.end))
    }
    if (start + duration <= 17 * 60) return { date: day, time: timeOf(start) }
  }
}

function scheduleLine(event: HQEvent, date: string) {
  const start = event.allDay ? 'All day' : event.date === date ? displayTime(event.time) : 'Continues'
  return [start, event.title, event.location].filter(Boolean).join(' · ')
}

function conflictLines(events: HQEvent[], date: string, minute: number) {
  const groups = remainingConflicts(timedSlotsOn(events, date), minute)
  const overlaps = []
  for (const slots of groups) {
    let longest = slots[0]
    for (const slot of slots.slice(1)) {
      overlaps.push(longest.event.title + ' overlaps ' + slot.event.title)
      if (longest.end < slot.end) longest = slot
    }
  }
  return overlaps
}

// A specific calendar question should never silently answer for today or
// include unrelated tasks. The local planner understands one civil day.
function calendarConflicts(text: string, events: HQEvent[], today: string, now: Date) {
  const query = text.replace(/['’]s\b/gi, '')
  const { date, token } = parseDay(query, today)
  const rest = query.replace(token, '')
  if (
    parseDay(rest, today).date ||
    (!date && /\bconflicts?\s+(?:on|during|for)\s+(?!my\b|me\b|the calendar\b)/i.test(rest)) ||
    /\b(?:between|until|through|weekends?|weeks?|months?|years?|days?|next|last)\b|\d/i.test(rest) ||
    (date && !validDate(date))
  ) {
    return reply('I can check calendar conflicts one day at a time. Which date should I check?')
  }
  if (!date || date === today) {
    const lines = conflictLines(events, today, currentMinute(now))
    return reply(
      lines.length
        ? 'Calendar conflicts remaining today\n' + list(lines, 4)
        : 'I found no ongoing or upcoming calendar conflicts today in the selected context.',
    )
  }
  const label = asDate(date).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: date.slice(0, 4) !== today.slice(0, 4) ? 'numeric' : undefined,
  })
  const lines = conflictLines(events, date, 0)
  return reply(
    lines.length
      ? 'Calendar conflicts for ' + label + '\n' + list(lines, 4)
      : 'I found no calendar conflicts for ' + label + ' in the selected context.',
  )
}

function attention(tasks: Task[], events: HQEvent[] | undefined, today: string, now: Date) {
  const overdue = tasks.filter((task) => isOverdue(task, today))
  const waiting = tasks.filter((task) => task.status === 'Waiting' && !isOverdue(task, today))
  const due = tasks.filter((task) => task.date === today && task.status !== 'Waiting')
  const priority = tasks.filter(
    (task) => task.priority && task.status !== 'Waiting' && (!task.date || task.date > today),
  )
  const overlaps = events ? conflictLines(events, today, currentMinute(now)) : []
  const group = (heading: string, entries: Task[]) =>
    entries.length ? heading + '\n' + list(entries.map(taskLine), 4) : ''
  return (
    [
      group('Overdue', overdue),
      overlaps.length ? 'Calendar conflicts remaining today\n' + list(overlaps, 4) : '',
      group('Due today', due),
      group('Waiting for a response', waiting),
      group('Other priorities', priority),
    ]
      .filter(Boolean)
      .join('\n\n') ||
    'I found no items needing attention in the selected context.' +
      (events ? ' Calendar checks cover ongoing and upcoming conflicts today.' : '')
  )
}

function browse(input: string, data: Data, scope: ContextSelection): Reply | null {
  const has = (source: Source) => scope.sources.includes(source)
  if (/\b(?:notes?|files?|documents?)\b/i.test(input)) {
    if (!has('notes') && !scope.noteIds.length) return missing('notes')
    const term = input.match(/\b(?:about|on|containing|for|named)\s+(.+?)\??$/i)?.[1]?.toLowerCase() ?? ''
    const hits = selectedNotes(data, scope).filter((note) =>
      (note.title + ' ' + note.text).toLowerCase().includes(term),
    )
    return reply(
      hits.length
        ? hits
            .slice(0, 5)
            .map((note) => {
              const index = Math.max(0, note.text.toLowerCase().indexOf(term) - 80)
              const text =
                (index ? '…' : '') +
                textSlice(note.text, index, index + 360) +
                (note.text.length > index + 360 ? '…' : '')
              return note.title + '\n' + text
            })
            .join('\n\n')
        : 'I couldn’t find a matching note. You can add notes or import files from Connections.',
    )
  }
  if (/\bprojects?\b/i.test(input)) {
    if (!has('projects')) return missing('projects')
    return reply(
      list(
        data.projects.map((project) =>
          [project.title, project.nextAction || project.description].filter(Boolean).join(' · '),
        ),
      ) || 'You haven’t added any projects yet.',
    )
  }
  if (/\b(?:career|résumé|resume|skills?)\b/i.test(input)) {
    if (!has('career')) return missing('career')
    return reply(
      list(
        data.career.map((row) => [row.title, row.organization, row.summary].filter(Boolean).join(' · ')),
      ) || 'Add career entries to see your experience and skills here.',
    )
  }
  if (/\b(?:goals?|leadership|journal|reflections?)\b/i.test(input)) {
    if (!has('leadership')) return missing('leadership')
    return reply(
      list([
        ...data.goals.map((goal) => [goal.title, goal.date].filter(Boolean).join(' · ')),
        ...data.entries.map((entry) =>
          [entry.title, entry.nextAction || entry.text].filter(Boolean).join(' · '),
        ),
      ]) || 'Add your first goal or reflection in Leadership.',
    )
  }
  if (/\b(?:feed|posts?)\b/i.test(input)) {
    if (!has('feed')) return missing('feed')
    return reply(
      list(
        data.posts
          .filter((post) => !post.hidden)
          .map((post) => post.title + ' · ' + textSlice(post.body, 0, 150)),
      ) || 'You have no visible posts.',
    )
  }
  return null
}

export function localReply(
  input: string,
  data: Data,
  now: Date,
  scope: ContextSelection = localScope,
): Reply {
  const text = input.trim()
  const requested = taskRequest(text, data, now, scope, false)
  if (requested) return typeof requested === 'string' ? reply(requested) : taskReview(requested)
  if (!/^schedule(?:\s+for)?\s+(today|tomorrow)\??$/i.test(text)) {
    const command = commandReply(text, now)
    const flexibleFocus = /\bfocus\b/i.test(text) && command?.content.startsWith('When should it start?')
    if (command && !flexibleFocus) return command
  }
  const today = dateKey(now)
  const wantsTime = /\b(?:focus|free time|free slot|find time|available time|am I free)\b/i.test(text)
  if (!wantsTime && /\bconflicts?\b/i.test(text) && !/\b(?:attention|urgent|overdue|waiting)\b/i.test(text)) {
    return scope.sources.includes('calendar')
      ? calendarConflicts(text, data.events, today, now)
      : reply('Choose Calendar in Context so I can check for conflicts.')
  }
  const explicitDate = parseDay(text, today).date
  const date = explicitDate || today
  if (!validDate(date)) return reply('That date isn’t valid. Try “tomorrow” or a date in YYYY-MM-DD format.')
  const hasTasks = scope.sources.includes('tasks') || !!scope.taskIds?.length
  const hasEvents = scope.sources.includes('calendar')
  const tasks = selectedTasks(data, scope, false).sort(byRank)
  const events = hasEvents ? data.events : []
  if (wantsTime) {
    if (!hasEvents) return missing('calendar')
    const { duration } = parseLength(text, 45)
    if (!Number.isInteger(duration) || duration <= 0 || duration > 480) {
      return reply('Choose a focus session of 1 to 480 whole minutes within the 9 AM to 5 PM window.')
    }
    const slot = findFocus(events, tasks, date, now, duration, explicitDate ? 1 : 7)
    if (!slot)
      return reply(
        'I couldn’t fit ' +
          duration +
          ' minutes between 9 AM and 5 PM ' +
          (explicitDate ? 'on ' + readableDate(date) : 'over the next seven days') +
          '. Try a shorter block or another day.',
      )
    const end = displayTime(timeOf(minutes(slot.time) + duration))
    return reply(
      'I found ' +
        duration +
        ' minutes on ' +
        readableDate(slot.date) +
        ', from ' +
        displayTime(slot.time) +
        ' to ' +
        end +
        '. I checked your calendar' +
        (hasTasks ? ' and allowed 30 minutes for each timed task.' : '. Timed tasks weren’t included.'),
      [{ type: 'event', title: 'Focus time', ...slot, duration }],
    )
  }
  if (/\b(?:attention|urgent|overdue|waiting|conflicts?)\b/i.test(text)) {
    if (!hasTasks && !hasEvents) return missing('tasks')
    return reply(attention(tasks, hasEvents ? events : undefined, today, now))
  }
  const records = browse(text, data, scope)
  if (records) return records
  if (/\b(?:schedule|calendar|events?|meetings?|appointments?|agenda)\b/i.test(text)) {
    if (!hasEvents) return missing('calendar')
    const schedule = eventsOn(events, date)
    return reply(
      readableDate(date) +
        '\n' +
        (list(
          schedule.map((event) => scheduleLine(event, date)),
          12,
        ) || 'Your calendar is clear.'),
    )
  }
  if (/\b(?:tasks?|to-?dos?|priorities)\b/i.test(text)) {
    if (!hasTasks) return missing('tasks')
    const items = tasks.filter(
      (task) => (!explicitDate || task.date === date) && (!/priorities/i.test(text) || task.priority),
    )
    return reply(list(items.map(taskLine), 12) || 'No open tasks matched that request.')
  }
  if (/\b(?:plan|organize|today|tomorrow|day|first|next|brief|start|prioritize)\b/i.test(text)) {
    if (!hasTasks && !hasEvents) return missing('tasks')
    const forDay = tasks
      .filter((task) => task.status !== 'Waiting' && (task.date <= date || !task.date))
      .sort((a, b) => Number(isOverdue(b, date)) - Number(isOverdue(a, date)) || byRank(a, b))
    const upcoming = eventsOn(events, date).filter(
      (event) => date !== today || eventInterval(event, date).end > currentMinute(now),
    )
    const parts = [readableDate(date)]
    if (forDay.length) {
      const first = forDay[0]
      const when = isOverdue(first, date)
        ? date === today
          ? ' It’s overdue.'
          : ' It’s due before then.'
        : first.time
          ? ' It’s due at ' + displayTime(first.time) + '.'
          : ''
      parts.push('Start with “' + first.title + '”.' + when)
      if (forDay.length > 1) parts.push('Then tackle\n' + list(forDay.slice(1, 4).map(taskLine)))
    } else if (hasTasks) parts.push('You have no open tasks to tackle that day.')
    if (hasEvents)
      parts.push(
        upcoming.length
          ? 'On the calendar\n' + list(upcoming.map((event) => scheduleLine(event, date)))
          : 'No remaining calendar events that day.',
      )
    const waiting = tasks.filter((task) => task.status === 'Waiting' && task.date <= date)
    if (waiting.length) parts.push('Follow up on\n' + list(waiting.map(taskLine), 3))
    if (!forDay.length && !upcoming.length)
      parts.push('Try “Add a task to review my goals tomorrow” or “Find time to focus”.')
    return reply(parts.join('\n\n'))
  }
  return reply(
    'I can plan your day, check deadlines, find focus time and look up workspace information on this device.\n\n' +
      'Try “What needs attention?”, “Add a task to order lunch tomorrow”, “Schedule a walk tomorrow at noon for 30 minutes” or “Note: Trip ideas: Visit the coast”.\n\nConnect an AI provider for broader questions.',
  )
}
