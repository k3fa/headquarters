import { ChevronDown, ChevronRight, ExternalLink, Flag, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useSync } from '../sync/context'
import { SuggestedPlan } from './Suggestions'
import { useHQ } from '../store'
import type { Task } from '../types'
import { PageTitle } from '../ui'
import { addDays, displayTime, safeUrl } from '../utils'
import { groupedTasks, isOverdue, taskFilters, type TaskFilter, type TaskGroup } from './logic'
import { ProjectLabel, TaskCheck, taskDate, useTaskStatus } from './shared'

const filters: Record<TaskFilter, string> = {
  all: 'All',
  today: 'Today',
  next: 'Upcoming',
  waiting: 'Waiting',
  done: 'Done',
}
const emptyLabels: Record<TaskFilter, string> = {
  all: 'No tasks yet',
  today: 'No tasks for today',
  next: 'No tasks in the next 7 days',
  waiting: 'No waiting tasks',
  done: 'No completed tasks',
}
const headings: Record<TaskGroup, string> = {
  today: 'Today',
  next: 'Next 7 days',
  later: 'Later',
  waiting: 'Waiting',
  done: 'Completed',
}
export const statuses: Task['status'][] = ['Next', 'In progress', 'Waiting', 'Done']

function TaskRow({ task, selected }: { task: Task; selected: boolean }) {
  const { data, today, open } = useHQ()
  const changeStatus = useTaskStatus()
  const project = data.projects.find((p) => p.id === task.projectId)
  const overdue = isOverdue(task, today)
  const done = task.status === 'Done'
  const source = safeUrl(task.url)
  const title = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (selected) {
      // The shell first focuses the destination page on navigation.
      const frame = requestAnimationFrame(() => {
        title.current?.focus({ preventScroll: true })
        title.current?.scrollIntoView({ block: 'center' })
      })
      return () => cancelAnimationFrame(frame)
    }
  }, [selected])

  return (
    <div className={'planning-work-row' + (done ? ' done' : '')} key={task.id}>
      <TaskCheck task={task} />
      <button
        ref={title}
        type="button"
        className="planning-task-info"
        onClick={() => open({ kind: 'task', id: task.id })}
      >
        <span className="planning-work-title">
          <span className="planning-row-title">{task.title}</span>
          {task.priority && !done && <Flag size={14} className="planning-flag" aria-label="High priority" />}
        </span>
        <span className="planning-details">
          {project && (
            <>
              <ProjectLabel project={project} />
              <span aria-hidden="true">·</span>
            </>
          )}
          <span className={overdue ? 'planning-overdue' : undefined}>
            {overdue && 'Overdue · '}
            {taskDate(task.date, today)}
            {task.time && ' · ' + displayTime(task.time)}
          </span>
        </span>
      </button>
      <div className="planning-work-actions">
        {source && (
          <a
            className="icon-btn"
            href={source}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={'Open source for ' + task.title}
            title="Open source"
          >
            <ExternalLink size={16} aria-hidden="true" />
          </a>
        )}
        <select
          aria-label={'Status for ' + task.title}
          value={task.status}
          onChange={(e) => changeStatus(task, e.currentTarget.value as Task['status'])}
        >
          {statuses.map((status) => (
            <option key={status}>{status}</option>
          ))}
        </select>
      </div>
    </div>
  )
}

function TaskSection({
  group,
  tasks,
  collapsible,
}: {
  group: TaskGroup
  tasks: Task[]
  collapsible: boolean
}) {
  const { target } = useHQ()
  const focused = tasks.some((task) => task.id === target)
  const [expanded, setExpanded] = useState(!collapsible || focused)
  useEffect(() => {
    if (focused) setExpanded(true)
  }, [focused, target])
  const visible = !collapsible || expanded
  const label = (
    <>
      {headings[group]} <span className="planning-count">{tasks.length}</span>
    </>
  )
  return (
    <section className="planning-task-section" aria-labelledby={'planning-heading-' + group}>
      <h2 id={'planning-heading-' + group}>
        {collapsible ? (
          <button type="button" aria-expanded={visible} onClick={() => setExpanded(!visible)}>
            {visible ? (
              <ChevronDown size={16} aria-hidden="true" />
            ) : (
              <ChevronRight size={16} aria-hidden="true" />
            )}
            {label}
          </button>
        ) : (
          label
        )}
      </h2>
      {visible && tasks.map((task) => <TaskRow task={task} selected={target === task.id} key={task.id} />)}
    </section>
  )
}

export function WorkPlan() {
  const { data, today, target, go, open } = useHQ()
  const filter = taskFilters.find((value) => value === target) || 'all'
  const suggestions = useSync().sources.length > 0 && (filter === 'all' || filter === 'today')
  const groups = groupedTasks(data.tasks, today)
  const shown = (Object.keys(groups) as TaskGroup[]).filter(
    (group) => (filter === 'all' || filter === group) && groups[group].length,
  )
  const addTask = () => open({ kind: 'task', date: filter === 'next' ? addDays(today, 1) : today })

  return (
    <div className="planning-page">
      <PageTitle title="Work plan">
        <button type="button" className="btn primary" onClick={addTask}>
          <Plus size={17} aria-hidden="true" />
          Task
        </button>
      </PageTitle>
      <div className="planning-segments planning-filters" role="group" aria-label="Filter tasks">
        {taskFilters.map((value) => (
          <button
            type="button"
            aria-pressed={value === filter}
            key={value}
            title={value === 'next' ? 'Next 7 days' : undefined}
            onClick={() => go('plan', value)}
          >
            {filters[value]}
          </button>
        ))}
      </div>
      <div className="panel planning-work-list">
        {suggestions && <SuggestedPlan />}
        {shown.map((group) => (
          <TaskSection
            group={group}
            key={group}
            tasks={groups[group]}
            collapsible={group === 'done' && filter === 'all'}
          />
        ))}
        {!shown.length && !suggestions && (
          <div className="planning-blank">
            <span>{emptyLabels[filter]}</span>
            {filter === 'all' ? (
              <button type="button" className="btn" onClick={addTask}>
                <Plus size={16} aria-hidden="true" />
                Add task
              </button>
            ) : (
              <button type="button" className="btn" onClick={() => go('plan', 'all')}>
                Clear filters
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
