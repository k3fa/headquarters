import { DAY, daysBetween, eventInterval, eventsOn, minutes, timeOf, validDate } from '../plan/logic'
import { searchKey } from '../searchKey'
import { textSlice } from '../textSlice'
import type { HQEvent, Task } from '../types'
import { dateKey, displayTime } from '../utils'
import type { Connection, SyncedItem } from './types'

// A derived event never enters Data. A plain object imported in a backup also
// cannot forge this marker and gain access to a different item's detail.
const source = Symbol('connected calendar')
type DisplayEvent = HQEvent & { [source]?: SyncedItem }
export function originOf(event: DisplayEvent) {
  return event[source]
}

function clock(date: Date) {
  return date.getHours() * 60 + date.getMinutes()
}

function asCalendarEvent(item: SyncedItem): DisplayEvent | undefined {
  if (item.kind !== 'calendar' || item.end === undefined || item.end < item.at) return
  const start = new Date(item.at)
  const end = new Date(item.end)
  const date = dateKey(start)
  const stop = dateKey(end)
  if (!validDate(date) || !validDate(stop)) return
  // Calendar layout is on a civil time axis. All-day boundaries are exclusive
  // local midnights, even when a day actually lasts 23 or 25 hours.
  const days = daysBetween(date, stop)
  const wallMinutes =
    days * DAY + clock(end) - clock(start) + (end.getSeconds() || end.getMilliseconds() ? 1 : 0)
  // In the repeated fall-back hour, a nonempty appointment can appear to end
  // before it began on a wall clock. Keep its actual duration in that case.
  const duration = item.allDay
    ? Math.max(1, days) * DAY
    : wallMinutes > 0
      ? wallMinutes
      : Math.max(1, Math.ceil((item.end - item.at) / 60000))
  return {
    [source]: item,
    id: JSON.stringify([item.sourceId, item.id]),
    date,
    time: item.allDay ? '' : timeOf(clock(start)),
    title: item.title.trim() || 'Untitled event',
    color: 'blue',
    duration,
    allDay: !!item.allDay,
    location: item.location || '',
    notes: '',
  }
}

const titleKey = (value: string) => searchKey(value.trim().replace(/\s+/g, ' '))
const sameMeeting = (e: HQEvent) =>
  JSON.stringify([e.date, e.allDay ? '' : e.time, e.duration, titleKey(e.title)])

// Keep every separately editable workspace event. Prefer those records to a
// matching copy in the connected calendars, including one-time imports.
export function calendarEvents(local: HQEvent[], incoming: SyncedItem[]): HQEvent[] {
  if (!incoming.length) return local
  const seen = new Set(local.map(sameMeeting))
  const display = local.slice()
  for (const item of incoming) {
    const event = asCalendarEvent(item)
    if (!event) continue
    const key = sameMeeting(event)
    if (seen.has(key)) continue
    display.push(event)
    seen.add(key)
  }
  return display
}

type Candidate = {
  key: string
  title: string
  reason: string
  before?: number
} & ({ item: SyncedItem; task?: never } | { task: Task; item?: never })

export type Suggestion = Candidate & { start?: string; end?: string; fullDay?: boolean }

// Only an opaque local lookup key goes into the dismissal list. Never persist
// a subject, filename, mailbox label, address or source ID with a dismissal.
function fingerprint(parts: string[]) {
  const input = JSON.stringify(parts)
  let a = 2166136261
  let b = 5381
  for (let i = 0; i < input.length; i++) {
    const unit = input.charCodeAt(i)
    a = Math.imul(a ^ unit, 16777619)
    b = Math.imul(b, 33) ^ unit
  }
  return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36)
}

export const taskSuggestionKey = (day: string, id: string) => fingerprint([day, 'task', id])

type PlannerInput = {
  now: Date
  tasks: Task[]
  events: HQEvent[]
  mail: SyncedItem[]
  files: SyncedItem[]
  sources: Pick<Connection, 'id' | 'label'>[]
  dismissed: ReadonlySet<string>
}

const recent = (now: Date, item: SyncedItem, days: number) => {
  const age = now.valueOf() - item.at
  return age >= 0 && age < days * 86_400_000
}
const excluded =
  /(^|[/:\\.])\s*(?:\[gmail\]\s*)?(?:sent(?: items| mail)?|outbox|trash|deleted(?: items| messages)?|drafts?|junk(?: e-?mail)?|spam|bin)\s*($|[/:\\.])/i

export function skipMailbox(name = '') {
  return excluded.test(name)
}

// Generate a small, diverse set of actions using only local metadata. No
// provider prompts, message bodies, speculative replies or external writes.
export function dayPlan({ now, tasks, events, mail, files, sources, dismissed }: PlannerInput) {
  if (!sources.length) return []
  const today = dateKey(now)
  const names = new Map(sources.map((s) => [s.id, s.label]))
  const calendar = eventsOn(events, today)
  const existing = new Set(tasks.map((task) => titleKey(task.title)))
  const meetings: Candidate[] = []
  const messages: Candidate[] = []
  const documents: Candidate[] = []
  const backlog: Candidate[] = []
  const chosen = new Set<string>()
  function offer(target: Candidate[], item: SyncedItem, prefix: string, reason: string, before?: number) {
    const label = names.get(item.sourceId)
    if (!label || !item.title.trim()) return
    const key = fingerprint([item.sourceId, item.kind, item.id])
    const subject = item.title.trim().replace(/\s+/g, ' ')
    const title = textSlice(
      searchKey(subject).startsWith(searchKey(prefix)) ? subject : prefix + subject,
      0,
      240,
    ).trim()
    const normalized = titleKey(title)
    if (chosen.has(normalized) || existing.has(normalized) || existing.has(titleKey(item.title))) return
    // Do not replace a dismissed item with an identical copy from a second folder.
    chosen.add(normalized)
    if (dismissed.has(key)) return
    target.push({ key, item, title, reason: label + ' · ' + reason, before })
  }
  for (const event of calendar) {
    const item = originOf(event)
    if (!item || event.allDay || item.at <= now.valueOf()) continue
    offer(meetings, item, 'Prepare for ', 'Starts at ' + displayTime(event.time), minutes(event.time))
  }

  const newest = (a: SyncedItem, b: SyncedItem) => b.at - a.at
  for (const item of mail.slice().sort((a, b) => Number(!!b.unread) - Number(!!a.unread) || newest(a, b))) {
    if (item.kind !== 'mail' || skipMailbox(item.mailbox) || !recent(now, item, item.unread ? 14 : 2))
      continue
    offer(messages, item, 'Review ', item.unread ? 'Unread email' : 'Recent email')
  }
  for (const item of files.slice().sort(newest)) {
    if (item.kind !== 'drive' || !recent(now, item, 7)) continue
    offer(
      documents,
      item,
      'Review ',
      dateKey(new Date(item.at)) === today ? 'File edited today' : 'Recently changed file',
    )
  }
  const tasksDue = tasks.filter(
    (task) =>
      task.status !== 'Done' &&
      task.status !== 'Waiting' &&
      !task.time &&
      (task.date ? task.date <= today : task.priority),
  )
  tasksDue.sort(
    (a, b) => Number(b.priority) - Number(a.priority) || (a.date || 'z').localeCompare(b.date || 'z'),
  )
  for (const task of tasksDue) {
    const key = taskSuggestionKey(today, task.id)
    if (dismissed.has(key)) continue
    backlog.push({
      task,
      key,
      title: task.title,
      reason: 'Work plan · ' + (!task.date ? 'High priority' : task.date < today ? 'Overdue' : 'Due today'),
    })
    if (backlog.length === 6) break
  }

  const occupied = [
    ...calendar.map((event) => eventInterval(event, today)),
    ...tasks
      .filter((t) => t.status !== 'Done' && t.date === today && !!t.time)
      .map((t) => ({ start: minutes(t.time), end: minutes(t.time) + 30 })),
  ].sort((a, b) => a.start - b.start)
  const round = (minute: number) => Math.ceil(minute / 5) * 5
  const earliest = Math.max(9 * 60, round(clock(now) + (now.getSeconds() || now.getMilliseconds() ? 1 : 0)))
  function nextSlot(length: number) {
    let start = earliest
    for (const block of occupied) {
      if (start + length <= block.start) break
      start = Math.max(start, round(block.end))
    }
    return start
  }
  const free = nextSlot(15) + 15 <= 17 * 60
  const scheduled: Suggestion[] = []
  const overflow: Suggestion[] = []
  // Re-scan from the start for each entry so a smaller job can use an
  // earlier gap. Prep must fit before its meeting or remain unscheduled.
  for (let i = 0; i < 6; i++) {
    for (const group of [meetings, backlog, messages, documents]) {
      const entry = group[i]
      if (!entry) continue
      const length = entry.task ? 30 : 15
      const start = nextSlot(length)
      const end = start + length
      if (end <= Math.min(17 * 60, entry.before ?? Infinity)) {
        scheduled.push({ ...entry, start: timeOf(start), end: timeOf(end) })
        occupied.push({ start, end })
        occupied.sort((a, b) => a.start - b.start)
      } else overflow.push({ ...entry, fullDay: !free })
      if (scheduled.length + overflow.length === 6) break
    }
    if (scheduled.length + overflow.length === 6) break
  }
  return [...scheduled.sort((a, b) => a.start!.localeCompare(b.start!)), ...overflow]
}
