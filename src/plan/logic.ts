import type { HQEvent, Task } from '../types'
import { addDays } from '../utils'
import type { Interval } from './calendarMath'

export const DAY = 24 * 60
export const MAX_DURATION = DAY * 366
const DAY_MS = 86_400_000

export function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) return false
  const parsed = new Date(date + 'T00:00:00Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

export function validTime(time: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
}

export function minutes(time: string): number {
  return time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : 0
}

export function timeOf(value: number): string {
  const local = ((value % DAY) + DAY) % DAY
  return String(Math.floor(local / 60)).padStart(2, '0') + ':' + String(local % 60).padStart(2, '0')
}

// Treat local date keys as civil dates. Subtracting local timestamps would change
// the length of a calendar day when crossing a daylight-saving transition.
export function daysBetween(start: string, end: string): number {
  return (Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / DAY_MS
}

/** Unclipped wall-clock minutes relative to midnight on date. */
export function eventInterval(event: HQEvent, date: string): Interval {
  const start = daysBetween(date, event.date) * DAY + (event.allDay ? 0 : minutes(event.time))
  return { start, end: start + event.duration }
}

function compareEvents(a: HQEvent, b: HQEvent) {
  return (
    Number(!!b.allDay) - Number(!!a.allDay) ||
    a.date.localeCompare(b.date) ||
    a.time.localeCompare(b.time) ||
    b.duration - a.duration
  )
}

/** Events intersecting a local date, including events that began on a prior date. */
export function eventsOn(events: readonly HQEvent[], date: string): HQEvent[] {
  return events
    .filter((event) => event.date <= date && eventInterval(event, date).end > 0)
    .sort(compareEvents)
}

export const currentMinute = (now: Date) => now.getHours() * 60 + now.getMinutes()

type TimedSlot = Interval & { event: HQEvent }

/** Timed appointments crossing this civil date, including earlier starts. */
export function timedSlotsOn(events: readonly HQEvent[], date: string): TimedSlot[] {
  const slots: TimedSlot[] = []
  for (const event of events) {
    if (event.allDay || event.date > date) continue
    const { start, end } = eventInterval(event, date)
    if (end > 0 && start < DAY && end > start) slots.push({ event, start, end })
  }
  return slots.sort((a, b) => a.start - b.start || a.event.id.localeCompare(b.event.id))
}

/** Start-sorted slots use half-open intervals. Once either appointment has
 * ended it cannot keep a conflict alive, even if the other runs much longer. */
export function remainingConflicts(slots: readonly TimedSlot[], minute: number) {
  const busy = slots.filter((slot) => slot.end > minute)
  const groups: TimedSlot[][] = []
  for (let i = 0; i < busy.length;) {
    const first = i
    let end = busy[i++].end
    while (i < busy.length && busy[i].start < end) end = Math.max(end, busy[i++].end)
    if (i > first + 1) groups.push(busy.slice(first, i))
  }
  return groups
}

/** Assign events to all visible dates without scanning the entire archive once per day. */
export function eventsForDates(events: readonly HQEvent[], dates: readonly string[]) {
  const first = dates[0]
  // A local clock can skip an entire civil date. Only use positional day
  // offsets when every date actually corresponds to its array index.
  if (dates.length < 2 || dates.some((date, index) => daysBetween(first, date) !== index))
    return dates.map((date) => ({ date, events: eventsOn(events, date) }))

  const days = dates.map((date) => ({ date, events: [] as HQEvent[] }))
  const last = dates[dates.length - 1]
  const spans: { event: HQEvent; from: number; until: number }[] = []
  for (const event of events) {
    if (event.date > last) continue
    const { start, end } = eventInterval(event, first)
    if (end <= 0) continue
    // Half-open ranges exclude the next day when a meeting ends at midnight.
    const from = Math.max(0, Math.floor(start / DAY))
    const until = Math.min(days.length, Math.ceil(end / DAY))
    spans.push({ event, from, until })
  }
  // The ordering is independent of the displayed day, including for ties.
  spans.sort((a, b) => compareEvents(a.event, b.event))
  for (const { event, from, until } of spans) {
    for (let i = from; i < until; i++) days[i].events.push(event)
  }
  return days
}

export function endFields(date: string, time: string, duration: number, allDay: boolean) {
  const end = (allDay ? 0 : minutes(time)) + duration
  // All-day editors include the last day. Storage uses the next midnight.
  return {
    endDate: addDays(date, Math.floor((end - (allDay ? 1 : 0)) / DAY)),
    endTime: allDay ? '' : timeOf(end),
  }
}

export function eventDuration(date: string, time: string, endDate: string, endTime: string, allDay: boolean) {
  return daysBetween(date, endDate) * DAY + (allDay ? DAY : minutes(endTime) - minutes(time))
}

export function isOverdue(task: Task, today: string): boolean {
  return !!task.date && task.date < today && task.status !== 'Done'
}

function compareTasks(a: Task, b: Task) {
  return (
    (a.date || '9999-12-32').localeCompare(b.date || '9999-12-32') ||
    Number(b.priority) - Number(a.priority) ||
    (a.time || '24:00').localeCompare(b.time || '24:00')
  )
}

export function priorities(tasks: readonly Task[], today: string) {
  const due: Task[] = []
  const past: Task[] = []
  const done: Task[] = []
  for (const task of tasks) {
    if (task.status === 'Waiting') continue
    if (task.date === today) {
      if (task.status === 'Done') done.push(task)
      else due.push(task)
    } else if (isOverdue(task, today)) past.push(task)
  }
  // Reserve slots for today's completions before filling spare room with older work.
  const spare = Math.max(0, 4 - due.length - done.length)
  return [
    ...due.sort((a, b) => Number(b.priority) - Number(a.priority)),
    ...past.sort(compareTasks).slice(0, spare),
    ...done,
  ].slice(0, 4)
}

export const taskFilters = ['all', 'today', 'next', 'waiting', 'done'] as const
export type TaskFilter = (typeof taskFilters)[number]
export type TaskGroup = Exclude<TaskFilter, 'all'> | 'later'

export function groupedTasks(tasks: readonly Task[], today: string): Record<TaskGroup, Task[]> {
  const result: Record<TaskGroup, Task[]> = { today: [], next: [], later: [], waiting: [], done: [] }
  const limit = addDays(today, 7)
  for (const task of tasks) {
    if (task.status === 'Done') result.done.push(task)
    else if (task.status === 'Waiting') result.waiting.push(task)
    else if (!task.date || task.date > limit) result.later.push(task)
    else if (task.date <= today) result.today.push(task)
    else result.next.push(task)
  }
  Object.values(result).forEach((items) => items.sort(compareTasks))
  return result
}

export const views = ['schedule', 'day', 'week', 'month'] as const
export type CalendarView = (typeof views)[number]

export function calendarRoute(target: string, today: string) {
  const [mode, date] = target.split('/')
  const view = views.find((key) => key === mode) || 'schedule'
  return { view, date: validDate(date || '') ? date : today }
}

export function calendarRouteFor(view: CalendarView, date: string) {
  return view + '/' + date
}
