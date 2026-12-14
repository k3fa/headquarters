import { Check, ChevronLeft, ChevronRight } from 'lucide-react'
import type { CSSProperties } from 'react'
import { useHQ } from '../store'
import type { Color, HQEvent, Project, Task } from '../types'
import { asDate, displayTime } from '../utils'
import { calendarLabel, useInspectEvent } from './connected'
import { DAY, eventInterval, timeOf } from './logic'

const colors: Record<Color, string> = {
  blue: '#3867D9',
  violet: '#9265C9',
  green: '#159479',
  orange: '#D57046',
  rose: '#D05884',
}

export function itemColor(color: Color) {
  return { '--planning-color': colors[color] } as CSSProperties
}

export function dayLabel(
  date: string,
  options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' },
) {
  return asDate(date).toLocaleDateString('en-US', options)
}

export function taskDate(date: string, today: string) {
  if (!date) return 'No date'
  if (date === today) return 'Today'
  return dayLabel(date, {
    month: 'short',
    day: 'numeric',
    year: date.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
  })
}

export function useTaskStatus() {
  const { update, toast } = useHQ()
  return (task: Task, status: Task['status']) => {
    if (task.status === status) return
    const apply = (from: Task['status'], to: Task['status'], action: string) =>
      update(
        (data) => {
          const current = data.tasks.find((item) => item.id === task.id)
          if (current && current.status === from) current.status = to
        },
        action + ' “' + task.title + '”',
        'plan',
      )
    const done = status === 'Done'
    apply(task.status, status, done ? 'Completed' : 'Updated')
    toast(done ? 'Task completed' : 'Task updated', () => apply(status, task.status, 'Restored'))
  }
}

export function TaskCheck({ task }: { task: Task }) {
  const changeStatus = useTaskStatus()
  const done = task.status === 'Done'
  return (
    <button
      type="button"
      className="planning-task-check"
      role="checkbox"
      aria-checked={done}
      aria-label={'Complete ' + task.title}
      onClick={() => changeStatus(task, done ? 'Next' : 'Done')}
    >
      <span>{done && <Check size={13} strokeWidth={3} aria-hidden="true" />}</span>
    </button>
  )
}

export function ProjectLabel({ project }: { project?: Project }) {
  if (!project) return null
  return (
    <span className="planning-project" style={itemColor(project.color)}>
      {project.title}
    </span>
  )
}

type StepperProps = {
  label: string
  unit: string
  onStep: (step: number) => void
  onReset: () => void
  active: boolean
  compact?: boolean
}
export function Stepper({ label, unit, onStep, onReset, active, compact }: StepperProps) {
  return (
    <div className={'planning-stepper' + (compact ? ' compact' : '')}>
      <button
        type="button"
        className={compact ? 'planning-today' : 'btn'}
        aria-label={active ? 'Today' : label + ', go to today'}
        title="Go to today"
        onClick={onReset}
      >
        {label}
      </button>
      <button type="button" className="icon-btn" aria-label={'Previous ' + unit} onClick={() => onStep(-1)}>
        <ChevronLeft size={compact ? 16 : 19} aria-hidden="true" />
      </button>
      <button type="button" className="icon-btn" aria-label={'Next ' + unit} onClick={() => onStep(1)}>
        <ChevronRight size={compact ? 16 : 19} aria-hidden="true" />
      </button>
    </div>
  )
}

export function durationLabel(total: number) {
  const values = [Math.floor(total / DAY), Math.floor((total % DAY) / 60), total % 60]
  return values
    .map((value, index) => (value ? value + ['d', 'h', 'm'][index]! : ''))
    .filter(Boolean)
    .join(' ')
}

export function eventTime(event: HQEvent, date: string) {
  if (event.allDay) return 'All day'
  const { start, end } = eventInterval(event, date)
  return [displayTime(timeOf(Math.max(0, start))), displayTime(timeOf(Math.min(end, DAY)))].join(' – ')
}

export function AgendaRow({
  event,
  date,
  compact = false,
}: {
  event: HQEvent
  date: string
  compact?: boolean
}) {
  const { today, now } = useHQ()
  const inspect = useInspectEvent()
  const readOnly = calendarLabel(event)
  const { start, end } = eventInterval(event, date)
  const currentMinute = now.getHours() * 60 + now.getMinutes()
  const isNow = date === today && !event.allDay && start <= currentMinute && end > currentMinute
  const detail =
    event.location ||
    (event.allDay
      ? event.duration > DAY
        ? durationLabel(event.duration)
        : ''
      : durationLabel(event.duration))
  const timing = eventTime(event, date)
  const label = compact && !event.allDay ? displayTime(timeOf(Math.max(0, start))) : timing
  return (
    <button
      className={'planning-agenda-row' + (compact ? ' compact' : '')}
      type="button"
      style={itemColor(event.color)}
      title={[event.title, timing, readOnly].filter(Boolean).join(' · ')}
      onClick={() => inspect(event)}
    >
      <span className="planning-agenda-time">{label}</span>
      <span className="planning-agenda-title">
        <span className="planning-row-title">{event.title}</span>
        {readOnly && <span className="planning-details">{readOnly}</span>}
        {detail && <span className="planning-details">{detail}</span>}
      </span>
      {isNow && <span className="planning-now">Now</span>}
    </button>
  )
}
