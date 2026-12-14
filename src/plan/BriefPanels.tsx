import { ArrowRight, CalendarDays, Flag, ListChecks, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useHQ } from '../store'
import { BriefSuggestions } from './Suggestions'
import type { Suggestion } from '../sync/plan'
import type { HQEvent, Task } from '../types'
import { addDays, displayTime } from '../utils'
import { eventsOn, isOverdue, priorities } from './logic'
import { AgendaRow, dayLabel, ProjectLabel, Stepper, TaskCheck, taskDate } from './shared'

function TaskProgress({ tasks }: { tasks: Task[] }) {
  const completed = tasks.filter((task) => task.status === 'Done').length
  if (!tasks.length) return null
  return (
    <span className="planning-progress" aria-live="polite">
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
        <circle cx="9" cy="9" r="7.5" fill="none" stroke="var(--line)" strokeWidth="2.5" />
        <circle
          cx="9"
          cy="9"
          r="7.5"
          fill="none"
          pathLength="1"
          stroke="var(--blue)"
          strokeWidth="2.5"
          strokeDasharray={completed / tasks.length + ' 1'}
          transform="rotate(-90 9 9)"
        />
      </svg>
      {completed} of {tasks.length}
    </span>
  )
}

export function PrioritiesPanel({ suggestions }: { suggestions: Suggestion[] }) {
  const { data, today } = useHQ()
  // Preserve the visible order when a checkbox is clicked. Re-select if the day,
  // task membership, or scheduling changes, including from other workspace views.
  const key = useMemo(
    () => JSON.stringify([today, data.tasks.map((t) => [t.id, t.date, t.priority, t.status === 'Waiting'])]),
    [today, data.tasks],
  )
  return <Priorities key={key} suggestions={suggestions} />
}

function Priorities({ suggestions }: { suggestions: Suggestion[] }) {
  const { data, today, go, open } = useHQ()
  const [visible] = useState(() => priorities(data.tasks, today).map((t) => t.id))
  const tasks = visible.map((id) => data.tasks.find((t) => t.id === id)).filter((t) => t !== undefined)
  const addTask = () => open({ kind: 'task', date: today })
  return (
    <section className="panel planning-panel" aria-labelledby="planning-priorities-heading">
      <header className="planning-panel-heading">
        <h2 id="planning-priorities-heading">
          <ListChecks size={19} aria-hidden="true" />
          Today’s priorities
        </h2>
        <div className="planning-panel-actions">
          <TaskProgress tasks={tasks} />
          <button className="icon-btn" aria-label="Add task" type="button" onClick={addTask}>
            <Plus size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="planning-panel-content">
        {tasks.map((task) => {
          const project = data.projects.find((p) => p.id === task.projectId)
          const overdue = isOverdue(task, today)
          const done = task.status === 'Done'
          return (
            <div className={'planning-priority' + (done ? ' done' : '')} key={task.id}>
              <TaskCheck task={task} />
              <button
                type="button"
                className="planning-task-info"
                onClick={() => open({ kind: 'task', id: task.id })}
              >
                <span className="planning-row-title">{task.title}</span>
                <span className="planning-details">
                  {project && <ProjectLabel project={project} />}
                  {overdue && <span className="planning-overdue">{taskDate(task.date, today)}</span>}
                </span>
              </button>
              {task.time ? (
                <span className="planning-priority-time">{displayTime(task.time)}</span>
              ) : task.priority && !done ? (
                <Flag className="planning-flag" size={15} aria-label="High priority" />
              ) : null}
            </div>
          )
        })}
        {suggestions.length > 0 && <BriefSuggestions rows={suggestions} />}
        {!tasks.length && !suggestions.length && (
          <div className="planning-blank">
            <span>No tasks for today</span>
            <button type="button" className="btn" onClick={addTask}>
              <Plus size={16} aria-hidden="true" />
              Add task
            </button>
          </div>
        )}
      </div>
      <button type="button" className="planning-panel-link" onClick={() => go('plan')}>
        View work plan <ArrowRight size={15} aria-hidden="true" />
      </button>
    </section>
  )
}

export function SchedulePanel({ calendar }: { calendar: HQEvent[] }) {
  const { today, go, open } = useHQ()
  const [selected, setSelected] = useState('')
  const date = selected || today
  const events = useMemo(() => eventsOn(calendar, date).slice(0, 4), [calendar, date])
  return (
    <section className="panel planning-panel" aria-labelledby="planning-schedule-heading">
      <header className="planning-panel-heading">
        <h2 id="planning-schedule-heading">
          <CalendarDays size={19} aria-hidden="true" />
          Schedule
        </h2>
        <Stepper
          compact
          active={date === today}
          label={date === today ? 'Today' : dayLabel(date)}
          unit="day"
          onStep={(step) => setSelected(addDays(date, step))}
          onReset={() => setSelected('')}
        />
      </header>
      <div className="planning-panel-content" aria-live="polite">
        {events.map((event) => (
          <AgendaRow key={event.id} event={event} date={date} compact />
        ))}
        {!events.length && (
          <div className="planning-blank">
            <span>Your schedule is open</span>
            <button type="button" className="btn" onClick={() => open({ kind: 'event', date })}>
              <Plus size={16} aria-hidden="true" />
              Add event
            </button>
          </div>
        )}
      </div>
      <button
        type="button"
        className="planning-panel-link"
        onClick={() => go('calendar', 'schedule/' + date)}
      >
        View calendar <ArrowRight size={15} aria-hidden="true" />
      </button>
    </section>
  )
}
