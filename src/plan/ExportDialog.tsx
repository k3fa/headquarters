import { Plus } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useHQ } from '../store'
import { Dialog } from '../ui'
import { dateKey, download } from '../utils'
import {
  calendarExport,
  calendarFileName,
  eventsInRange,
  exportRange,
  type DateRange,
} from './calendarExport'
import type { CalendarView } from './logic'
import { dayLabel } from './shared'

function rangeLabel({ start, end }: DateRange) {
  const label = (date: string) => dayLabel(date, { dateStyle: 'medium' })
  return start === end ? label(start) : label(start) + ' – ' + label(end)
}

function eventCount(count: number) {
  return count + (count === 1 ? ' event' : ' events')
}

export function ExportDialog({
  view,
  date,
  onClose,
}: {
  view: CalendarView
  date: string
  onClose: () => void
}) {
  const { data, toast, open } = useHQ()
  const range = exportRange(view, date)
  const current = eventsInRange(data.events, range)
  const [all, setAll] = useState(!current.length)
  const [includeLocations, setLocations] = useState(true)
  const [includeNotes, setNotes] = useState(false)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const active = useRef(false)
  const form = useRef<HTMLFormElement>(null)

  useLayoutEffect(() => {
    form.current?.querySelector<HTMLInputElement>('input[type=radio]:checked')?.focus()
    return () => {
      active.current = false
    }
  }, [])

  function dismiss() {
    active.current = false
    onClose()
  }

  if (!data.events.length) {
    return (
      <Dialog title="Export calendar" onClose={dismiss}>
        <p>No events to export yet.</p>
        <div className="actions">
          <button type="button" className="btn" onClick={dismiss}>
            Close
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              dismiss()
              open({ kind: 'event', date })
            }}
          >
            <Plus size={17} aria-hidden="true" />
            Add event
          </button>
        </div>
      </Dialog>
    )
  }

  const events = all ? data.events : current
  const fields = ['event titles', 'dates', 'times']
  if (includeLocations) fields.push('locations')
  if (includeNotes) fields.push('event notes')

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!events.length || active.current) return
    active.current = true
    setError('')
    setPending(true)
    try {
      const today = dateKey()
      const filename = calendarFileName(all ? { start: today, end: today } : range)
      const contents = await calendarExport(events, { includeLocations, includeNotes })
      if (!active.current) return
      download(filename, contents, 'text/calendar')
      dismiss()
      toast('Calendar download started')
    } catch (reason) {
      if (!active.current) return
      active.current = false
      setPending(false)
      setError(
        reason instanceof RangeError
          ? 'Some events couldn’t be exported. Check their dates and times, then try again.'
          : 'The download couldn’t start. Check your browser’s download settings and try again.',
      )
    }
  }

  return (
    <Dialog title="Export calendar" onClose={dismiss}>
      <form className="planning-export" ref={form} onSubmit={submit} onChange={() => setError('')}>
        <fieldset aria-label="Events to export" disabled={pending}>
          <label>
            <input
              type="radio"
              name="scope"
              value="current"
              disabled={!current.length}
              checked={!all}
              onChange={() => setAll(false)}
            />
            <span>
              Current view
              <small>
                {rangeLabel(range)} · {eventCount(current.length)}
              </small>
            </span>
          </label>
          <label>
            <input type="radio" name="scope" value="all" checked={all} onChange={() => setAll(true)} />
            <span>
              All events<small>{eventCount(data.events.length)}</small>
            </span>
          </label>
        </fieldset>
        <fieldset aria-label="Event details" disabled={pending}>
          <label>
            <input
              type="checkbox"
              checked={includeLocations}
              onChange={(e) => setLocations(e.target.checked)}
            />
            Include locations
          </label>
          <label>
            <input type="checkbox" checked={includeNotes} onChange={(e) => setNotes(e.target.checked)} />
            Include event notes
          </label>
        </fieldset>
        <div className="planning-export-info">
          <p aria-live="polite">This file includes {new Intl.ListFormat('en-US').format(fields)}.</p>
          <p>Timed events keep the same clock time in each calendar’s local time zone.</p>
          <p>Importing the file won’t keep calendars in sync. Repeated imports may create duplicates.</p>
        </div>
        {error && (
          <p role="alert" className="planning-error">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={dismiss}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={pending || !events.length}
            aria-live="polite"
          >
            {pending ? 'Preparing…' : error ? 'Retry' : 'Download .ics'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
