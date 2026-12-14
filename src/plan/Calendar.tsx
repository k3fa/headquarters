import { importRoute } from '../importSources'
import { Download, FileUp, Plus } from 'lucide-react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useHQ } from '../store'
import type { HQEvent } from '../types'
import { PageTitle } from '../ui'
import { addDays, asDate } from '../utils'
import { monday, monthGrid, shiftMonth } from './calendarMath'
import { calendarRoute, calendarRouteFor, eventsForDates, eventsOn, views, type CalendarView } from './logic'
import { AgendaRow, dayLabel, itemColor, Stepper } from './shared'
import { calendarLabel, useCalendarEvents, useInspectEvent } from './connected'
import { TimeGrid } from './TimeGrid'
import { ExportDialog } from './ExportDialog'

const labels: Record<CalendarView, string> = {
  schedule: 'Schedule',
  day: 'Day',
  week: 'Week',
  month: 'Month',
}
const phoneMedia = '(max-width: 779px)'
const smallViewport = () => matchMedia(phoneMedia).matches
const observeViewport = (update: () => void) => {
  const query = matchMedia(phoneMedia)
  query.addEventListener('change', update)
  return () => query.removeEventListener('change', update)
}

function weekDates(date: string) {
  return Array.from({ length: 7 }, (_, index) => addDays(date, index))
}

function rangeTitle(date: string, view: CalendarView) {
  if (view === 'month') return dayLabel(date, { month: 'long', year: 'numeric' })
  if (view === 'day') return dayLabel(date, { month: 'long', day: 'numeric', year: 'numeric' })
  const start = view === 'week' ? monday(date) : date
  const end = addDays(start, 6)
  const oneYear = start.slice(0, 4) === end.slice(0, 4)
  const oneMonth = start.slice(0, 7) === end.slice(0, 7)
  const from = dayLabel(start, {
    day: 'numeric',
    month: oneMonth ? 'long' : 'short',
    year: oneYear ? undefined : 'numeric',
  })
  const through = oneMonth
    ? asDate(end).getDate() + ', ' + end.slice(0, 4)
    : dayLabel(end, { month: 'short', day: 'numeric', year: 'numeric' })
  return from + '–' + through
}

function AgendaDay({ date, events }: { date: string; events: HQEvent[] }) {
  const { today, go, open } = useHQ()
  const label = dayLabel(date, { weekday: 'long', month: 'short', day: 'numeric' })
  const addEvent = () => open({ kind: 'event', date })
  return (
    <section className="planning-agenda-day" aria-label={label}>
      <header>
        <h3>
          <button
            type="button"
            aria-current={date === today ? 'date' : undefined}
            onClick={() => go('calendar', calendarRouteFor('day', date))}
          >
            {label}
          </button>
        </h3>
        {events.length > 0 && (
          <button type="button" className="icon-btn" aria-label={'Add event on ' + label} onClick={addEvent}>
            <Plus size={16} aria-hidden="true" />
          </button>
        )}
      </header>
      {events.map((event) => (
        <AgendaRow key={event.id} event={event} date={date} />
      ))}
      {!events.length && (
        <button type="button" className="planning-add-event" onClick={addEvent}>
          <Plus size={15} aria-hidden="true" />
          Add event
        </button>
      )}
    </section>
  )
}

function Month({ selected, compact, calendar }: { selected: string; compact: boolean; calendar: HQEvent[] }) {
  const { today, go } = useHQ()
  const inspect = useInspectEvent()
  const month = selected.slice(0, 7)
  const days = useMemo(() => eventsForDates(calendar, monthGrid(month + '-01')), [calendar, month])
  const select = (date: string, view: CalendarView) => go('calendar', calendarRouteFor(view, date))
  return (
    <div className="panel planning-month">
      <div className="planning-month-cells">
        {days.slice(0, 7).map(({ date }) => (
          <span key={'heading-' + date} className="planning-month-heading">
            {dayLabel(date, { weekday: 'short' })}
          </span>
        ))}
        {days.map(({ date, events }) => {
          const label = dayLabel(date, { dateStyle: 'full' })
          const current = date === today
          return (
            <div
              key={date}
              className={'planning-month-cell' + (date.slice(0, 7) !== month ? ' other-month' : '')}
            >
              <button
                type="button"
                aria-current={current ? 'date' : undefined}
                aria-pressed={compact ? selected === date : undefined}
                aria-label={label + ', ' + events.length + (events.length === 1 ? ' event' : ' events')}
                className="planning-month-date"
                onClick={() => select(date, compact ? 'month' : 'day')}
              >
                <span>{asDate(date).getDate()}</span>
                {compact && (
                  <span className="planning-day-dots">
                    {events.slice(0, 3).map((event) => (
                      <span key={event.id} style={itemColor(event.color)} />
                    ))}
                  </span>
                )}
              </button>
              {!compact &&
                events.slice(0, 3).map((event) => (
                  <button
                    type="button"
                    key={event.id}
                    className="planning-event-strip"
                    title={[event.title, calendarLabel(event)].filter(Boolean).join(' · ')}
                    style={itemColor(event.color)}
                    onClick={() => inspect(event)}
                  >
                    {[event.title, calendarLabel(event)].filter(Boolean).join(' · ')}
                  </button>
                ))}
              {!compact && events.length > 3 && (
                <button
                  type="button"
                  className="planning-month-more"
                  aria-label={'Show ' + (events.length - 3) + ' more events on ' + label}
                  onClick={() => select(date, 'day')}
                >
                  +{events.length - 3} more
                </button>
              )}
            </div>
          )
        })}
      </div>
      {compact && (
        <AgendaDay date={selected} events={days.find((day) => day.date === selected)?.events ?? []} />
      )}
    </div>
  )
}

export function Calendar() {
  const { today, go, target, open } = useHQ()
  const calendar = useCalendarEvents()
  const { view, date } = calendarRoute(target, today)
  const [exporting, setExporting] = useState(false)
  useEffect(() => setExporting(false), [target])
  const compact = useSyncExternalStore(observeViewport, smallViewport, () => false)
  const select = (mode: CalendarView, next: string) => go('calendar', calendarRouteFor(mode, next))
  const byDate = (step: number) =>
    select(view, view === 'month' ? shiftMonth(date, step) : addDays(date, step * (view === 'day' ? 1 : 7)))
  const week = weekDates(monday(date))

  return (
    <div className="planning-page planning-calendar">
      <PageTitle title="Calendar">
        <button
          type="button"
          className="btn planning-transfer"
          aria-label="Import calendar"
          title="Import calendar"
          onClick={() => open({ kind: 'import', id: importRoute('calendar') })}
        >
          <FileUp size={16} aria-hidden="true" />
          <span>Import</span>
        </button>
        <button
          type="button"
          className="btn planning-transfer"
          aria-label="Export calendar"
          title="Export calendar"
          onClick={() => setExporting(true)}
        >
          <Download size={16} aria-hidden="true" />
          <span>Export</span>
        </button>
        <button type="button" className="btn primary" onClick={() => open({ kind: 'event', date })}>
          <Plus size={17} aria-hidden="true" />
          Event
        </button>
      </PageTitle>
      {exporting && <ExportDialog view={view} date={date} onClose={() => setExporting(false)} />}
      <div className="planning-calendar-toolbar">
        <h2 aria-live="polite">{rangeTitle(date, view)}</h2>
        <Stepper
          label="Today"
          unit={view === 'schedule' ? 'week' : view}
          active={date === today}
          onReset={() => select(view, today)}
          onStep={byDate}
        />
        <div className="planning-segments" role="group" aria-label="Calendar view">
          {views.map((key) => (
            <button type="button" key={key} aria-pressed={view === key} onClick={() => select(key, date)}>
              {labels[key]}
            </button>
          ))}
        </div>
      </div>
      {view === 'schedule' && (
        <div className="panel planning-agenda">
          {eventsForDates(calendar, weekDates(date)).map((day) => (
            <AgendaDay key={day.date} date={day.date} events={day.events} />
          ))}
        </div>
      )}
      {view === 'month' && <Month calendar={calendar} selected={date} compact={compact} />}
      {(view === 'day' || view === 'week') && (
        <>
          {compact && (
            <div className="planning-week-picker" role="group" aria-label="Select day">
              {week.map((day) => (
                <button
                  key={day}
                  type="button"
                  aria-pressed={day === date}
                  aria-current={day === today ? 'date' : undefined}
                  title={dayLabel(day, { dateStyle: 'full' })}
                  onClick={() => select(view, day)}
                >
                  {dayLabel(day, { weekday: 'short' })} <span>{asDate(day).getDate()}</span>
                </button>
              ))}
            </div>
          )}
          {compact && view === 'week' ? (
            <div className="panel planning-agenda">
              <AgendaDay date={date} events={eventsOn(calendar, date)} />
            </div>
          ) : (
            <TimeGrid calendar={calendar} dates={view === 'day' ? [date] : week} compact={compact} />
          )}
        </>
      )}
    </div>
  )
}
