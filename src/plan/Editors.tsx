import { Trash2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useRecordConflict } from '../recordConflict'
import { useHQ } from '../store'
import type { Color, HQEvent, Modal, Task } from '../types'
import { Dialog } from '../ui'
import { addDays, safeUrl, uid } from '../utils'
import {
  calendarRoute,
  calendarRouteFor,
  DAY,
  endFields,
  eventDuration,
  MAX_DURATION,
  timeOf,
  validDate,
  validTime,
} from './logic'
import { dismissSuggestion } from './connected'
import { taskSuggestionKey } from '../sync/plan'
import { removeTask } from './taskLinks'
import { statuses } from './WorkPlan'

type Issue = { field: string; message: string }
function useIssue() {
  const [issue, setIssue] = useState<Issue>()
  const reject = (form: HTMLFormElement, field: string, message: string) => {
    setIssue({ field, message })
    const control = form.elements.namedItem(field)
    if (control instanceof HTMLElement) control.focus()
  }
  const fieldProps = (field: string) => ({
    name: field,
    'aria-invalid': field === issue?.field,
    'aria-describedby': field === issue?.field ? 'planning-error' : undefined,
  })
  return { issue, reject, fieldProps, clear: () => setIssue(undefined) }
}

function EditorActions({
  onDelete,
  issue,
  conflict,
}: {
  onDelete?: () => void
  issue?: Issue
  conflict: ReturnType<typeof useRecordConflict>
}) {
  return (
    <>
      {issue && (
        <p role="alert" id="planning-error" className="planning-error">
          {issue.message}
        </p>
      )}
      {conflict.notice}
      <div className="actions planning-editor-actions">
        {!conflict.stale && onDelete && (
          <button type="button" className="btn danger" onClick={onDelete}>
            <Trash2 size={15} aria-hidden="true" />
            Delete
          </button>
        )}
        {!conflict.stale && (
          <button type="button" className="btn" onClick={conflict.dismiss}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn primary">
          {conflict.stale ? 'Save as new' : 'Save'}
        </button>
      </div>
    </>
  )
}

export function TaskEditor() {
  const { data, today, page, target, update, toast, modal, close } = useHQ()
  const task = data.tasks.find((item) => item.id === modal?.id)
  const conflict = useRecordConflict(task, close, 'duplicate')
  const [draft, setDraft] = useState<Task>(
    () =>
      task || {
        id: uid(),
        title: modal?.title || '',
        priority: false,
        projectId: modal?.projectId || '',
        date: modal?.date ?? today,
        time: modal?.time || '',
        status: page === 'plan' && target === 'waiting' ? 'Waiting' : 'Next',
        notes: '',
        url: '',
      },
  )
  const { issue, reject, fieldProps, clear } = useIssue()
  const patch = (values: Partial<Task>) => setDraft((prev) => ({ ...prev, ...values }))

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const copy = conflict.stale
    if (!conflict.check(copy)) return
    const editing = task && !copy
    const form = e.currentTarget
    const title = draft.title.trim()
    const url = draft.url.trim()
    if (!title) return reject(form, 'title', 'Enter a task title.')
    if (draft.date && !validDate(draft.date)) return reject(form, 'date', 'Enter a valid due date.')
    if (draft.time && !draft.date) return reject(form, 'date', 'Choose a due date for this time.')
    if (draft.time && !validTime(draft.time)) return reject(form, 'time', 'Enter a valid time.')
    if (url && !safeUrl(url))
      return reject(form, 'url', 'Enter a source link starting with https:// or http://.')
    if (!task && modal?.id && !copy) return reject(form, 'title', 'This task was removed in another tab.')
    if (!editing && data.tasks.length >= 10_000)
      return reject(form, 'title', 'Remove a task before adding another.')
    const saved = {
      ...draft,
      id: copy ? uid() : draft.id,
      projectId: data.projects.some((project) => project.id === draft.projectId) ? draft.projectId : '',
      title,
      url,
      notes: draft.notes.trim(),
    }
    update(
      (data) => {
        const index = data.tasks.findIndex((item) => item.id === saved.id)
        if (index >= 0) data.tasks[index] = saved
        else data.tasks.unshift(saved)
      },
      (editing ? 'Updated' : 'Added') + ' “' + title + '”',
      'plan',
    )
    if (modal?.suggestionKey) {
      dismissSuggestion(modal.suggestionKey)
      dismissSuggestion(taskSuggestionKey(today, saved.id))
    }
    close()
    toast(copy ? 'Saved as a new item.' : editing ? 'Task updated' : 'Task added')
  }

  function erase() {
    if (!task || !conflict.check()) return
    let restore: ReturnType<typeof removeTask>
    update(
      (draft) => {
        restore = removeTask(draft, task.id)
      },
      'Deleted “' + task.title + '”',
      'plan',
    )
    close()
    toast('Task deleted', () => {
      if (restore) update(restore, 'Restored “' + task.title + '”', 'plan')
    })
  }

  return (
    <Dialog title={modal?.id ? 'Edit task' : 'New task'} onClose={conflict.dismiss}>
      {modal?.suggestionKey && (
        <p className="muted">Saving creates a workspace task that can be included in backups and Chat.</p>
      )}
      <form className="planning-editor" onSubmit={save} noValidate onChange={clear}>
        <div className="form-grid">
          <label className="field full">
            Title
            <input
              {...fieldProps('title')}
              required
              maxLength={240}
              value={draft.title}
              onChange={(e) => patch({ title: e.target.value })}
            />
          </label>
          <label className="field">
            Due date
            <input
              {...fieldProps('date')}
              type="date"
              value={draft.date}
              max="9999-12-31"
              onChange={(e) => patch({ date: e.target.value, time: e.target.value ? draft.time : '' })}
            />
          </label>
          <label className="field">
            Time
            <input
              {...fieldProps('time')}
              type="time"
              value={draft.time}
              disabled={!draft.date}
              onChange={(e) => patch({ time: e.target.value })}
            />
          </label>
          <label className="field">
            Project
            <select value={draft.projectId} onChange={(e) => patch({ projectId: e.target.value })}>
              <option value="">No project</option>
              {data.projects.map((project) => (
                <option value={project.id} key={project.id}>
                  {project.title}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Status
            <select
              value={draft.status}
              onChange={(e) => patch({ status: e.target.value as Task['status'] })}
            >
              {statuses.map((status) => (
                <option key={status}>{status}</option>
              ))}
            </select>
          </label>
          <label className="planning-checkbox full">
            <input
              type="checkbox"
              checked={draft.priority}
              onChange={(e) => patch({ priority: e.target.checked })}
            />
            High priority
          </label>
          <label className="field full">
            Source link
            <input
              {...fieldProps('url')}
              type="url"
              maxLength={2048}
              value={draft.url}
              placeholder="https://"
              onChange={(e) => patch({ url: e.target.value })}
            />
          </label>
          <label className="field full">
            Notes
            <textarea
              rows={3}
              maxLength={20000}
              value={draft.notes}
              onChange={(e) => patch({ notes: e.target.value })}
            />
          </label>
        </div>
        <EditorActions onDelete={task ? erase : undefined} issue={issue} conflict={conflict} />
      </form>
    </Dialog>
  )
}

type EventDraft = Omit<HQEvent, 'duration' | 'allDay'> & { allDay: boolean; endDate: string; endTime: string }
const colors: Record<Color, string> = {
  blue: 'Blue',
  violet: 'Violet',
  orange: 'Orange',
  green: 'Green',
  rose: 'Rose',
}

function initialEvent(
  existing: HQEvent | undefined,
  modal: Modal | null,
  today: string,
  now: Date,
): EventDraft {
  const allDay = existing ? !!existing.allDay : modal?.time === ''
  let date = existing?.date || modal?.date || today
  let time = existing?.time || modal?.time || ''
  if (!time && !allDay && date === today) {
    const nextHalfHour = (Math.floor((now.getHours() * 60 + now.getMinutes()) / 30) + 1) * 30
    if (nextHalfHour < DAY) time = timeOf(nextHalfHour)
    else date = addDays(date, 1)
  }
  time ||= '09:00'
  const end = endFields(date, time, existing?.duration || (allDay ? DAY : 30), allDay)
  return {
    id: uid(),
    title: modal?.title || '',
    notes: '',
    location: '',
    color: 'blue',
    ...existing,
    date,
    time,
    allDay,
    ...end,
    endTime: end.endTime || '09:30',
  }
}

function lengthOf(draft: EventDraft) {
  return eventDuration(draft.date, draft.time, draft.endDate, draft.endTime, draft.allDay)
}

// A narrow touch screen has no hover preview. Keep the ordinary single-line
// title control and show the full value only when the input cannot fit it.
function EventTitle({ title, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { title: string }) {
  const input = useRef<HTMLInputElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const field = input.current!
    const measure = () => setClipped(field.scrollWidth > field.clientWidth + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(field)
    measure()
    return () => observer.disconnect()
  }, [title])
  return (
    <label className="field full">
      Title
      <input ref={input} value={title} {...props} />
      {clipped && <small aria-hidden="true">{title}</small>}
    </label>
  )
}

export function EventEditor() {
  const { data, today, now, page, target, go, update, toast, modal, close } = useHQ()
  const event = data.events.find((item) => item.id === modal?.id)
  const conflict = useRecordConflict(event, close, 'duplicate')
  const [draft, setDraft] = useState(() => initialEvent(event, modal, today, now))
  const { issue, reject, fieldProps, clear } = useIssue()
  const patch = (values: Partial<EventDraft>) => setDraft((prev) => ({ ...prev, ...values }))

  function moveStart(values: Partial<EventDraft>) {
    const next = { ...draft, ...values }
    const duration = lengthOf(draft)
    if (
      validDate(next.date) &&
      (next.allDay || validTime(next.time)) &&
      duration > 0 &&
      duration <= MAX_DURATION
    ) {
      const end = endFields(next.date, next.time, duration, next.allDay)
      patch({ ...values, endDate: end.endDate, endTime: end.endTime || draft.endTime })
    } else patch(values)
  }

  function toggleAllDay(allDay: boolean) {
    const endDate =
      allDay && draft.endTime === '00:00' && draft.endDate > draft.date
        ? addDays(draft.endDate, -1)
        : draft.endDate
    const next = { ...draft, allDay, endDate }
    if (!allDay && lengthOf(next) <= 0) next.endDate = addDays(next.endDate, 1)
    setDraft(next)
  }

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const copy = conflict.stale
    if (!conflict.check(copy)) return
    const editing = event && !copy
    const form = e.currentTarget
    const { endDate, endTime, ...rest } = draft
    const title = draft.title.trim()
    if (!title) return reject(form, 'title', 'Enter an event title.')
    if (!validDate(draft.date)) return reject(form, 'date', 'Choose a valid start date.')
    if (!validDate(endDate)) return reject(form, 'endDate', 'Choose a valid end date.')
    if (!draft.allDay && !validTime(draft.time)) return reject(form, 'time', 'Choose a start time.')
    if (!draft.allDay && !validTime(endTime)) return reject(form, 'endTime', 'Choose an end time.')
    const duration = lengthOf(draft)
    if (endDate < draft.date) return reject(form, 'endDate', 'The end date cannot precede the start date.')
    if (duration <= 0) return reject(form, 'endTime', 'The event must end after it starts.')
    if (duration > MAX_DURATION) return reject(form, 'endDate', 'Events can last up to 366 days.')
    if (!event && modal?.id && !copy) return reject(form, 'title', 'This event was removed in another tab.')
    if (!editing && data.events.length >= 10_000)
      return reject(form, 'title', 'Remove an event before adding another.')
    const saved: HQEvent = {
      ...rest,
      title,
      duration,
      time: draft.allDay ? '' : draft.time,
      location: draft.location.trim(),
      notes: draft.notes.trim(),
    }
    if (copy) {
      saved.id = uid()
      delete saved.uid
    }
    update(
      (data) => {
        const index = data.events.findIndex((item) => item.id === saved.id)
        if (index >= 0) data.events[index] = saved
        else data.events.push(saved)
      },
      (editing ? 'Updated' : 'Added') + ' “' + title + '”',
      'calendar',
    )
    close()
    if (page === 'calendar') {
      const { view, date } = calendarRoute(target, today)
      // The selected date also controls narrow Week and Month agendas.
      const retainRange = view === 'schedule' && draft.date >= date && draft.date <= addDays(date, 6)
      if (!retainRange && date !== draft.date && (!editing || event.date !== draft.date)) {
        go('calendar', calendarRouteFor(view, draft.date))
      }
    }
    toast(copy ? 'Saved as a new item.' : editing ? 'Event updated' : 'Event added')
  }

  function erase() {
    if (!event || !conflict.check()) return
    const index = data.events.findIndex((item) => item.id === event.id)
    update(
      (data) => {
        data.events = data.events.filter((item) => item.id !== event.id)
      },
      'Deleted “' + event.title + '”',
      'calendar',
    )
    close()
    toast('Event deleted', () =>
      update(
        (data) => {
          if (!data.events.some((item) => item.id === event.id)) data.events.splice(index, 0, event)
        },
        'Restored “' + event.title + '”',
        'calendar',
      ),
    )
  }

  return (
    <Dialog title={modal?.id ? 'Edit event' : 'New event'} onClose={conflict.dismiss}>
      <form className="planning-editor planning-event-editor" onSubmit={save} noValidate onChange={clear}>
        <div className="form-grid">
          <EventTitle
            {...fieldProps('title')}
            required
            maxLength={240}
            title={draft.title}
            onChange={(e) => patch({ title: e.target.value })}
          />
          <label className="planning-checkbox full">
            <input type="checkbox" checked={draft.allDay} onChange={(e) => toggleAllDay(e.target.checked)} />
            All day
          </label>
          <label className="field">
            Start date
            <input
              {...fieldProps('date')}
              type="date"
              required
              max="9999-12-31"
              value={draft.date}
              onChange={(e) => moveStart({ date: e.target.value })}
            />
          </label>
          {!draft.allDay && (
            <label className="field">
              Start time
              <input
                {...fieldProps('time')}
                type="time"
                required
                value={draft.time}
                onChange={(e) => moveStart({ time: e.target.value })}
              />
            </label>
          )}
          <label className="field">
            End date
            <input
              {...fieldProps('endDate')}
              type="date"
              required
              max="9999-12-31"
              value={draft.endDate}
              onChange={(e) => patch({ endDate: e.target.value })}
            />
          </label>
          {!draft.allDay && (
            <label className="field">
              End time
              <input
                {...fieldProps('endTime')}
                type="time"
                required
                value={draft.endTime}
                onChange={(e) => patch({ endTime: e.target.value })}
              />
            </label>
          )}
          <label className="field full">
            Location
            <input
              maxLength={500}
              value={draft.location}
              onChange={(e) => patch({ location: e.target.value })}
            />
          </label>
          <label className="field full">
            Color
            <select value={draft.color} onChange={(e) => patch({ color: e.target.value as Color })}>
              {Object.entries(colors).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field full">
            Notes
            <textarea
              rows={3}
              maxLength={20000}
              value={draft.notes}
              onChange={(e) => patch({ notes: e.target.value })}
            />
          </label>
        </div>
        <EditorActions onDelete={event ? erase : undefined} issue={issue} conflict={conflict} />
      </form>
    </Dialog>
  )
}
