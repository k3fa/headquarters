import { Plus } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { useHQ } from '../store'
import type { HQEvent } from '../types'
import { displayTime } from '../utils'
import { partitionIntervals } from './calendarMath'
import { calendarRouteFor, DAY, eventInterval, eventsForDates, timeOf } from './logic'
import { calendarLabel, useInspectEvent } from './connected'
import { dayLabel, eventTime, itemColor } from './shared'

const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const HOUR_HEIGHT = 64
const TOTAL_HEIGHT = 24 * HOUR_HEIGHT
const INITIAL_HOUR = 8

function placeEvents(events: HQEvent[], date: string, compact: boolean) {
  const min = compact ? 40 : 24
  return partitionIntervals(
    events
      .filter((event) => !event.allDay)
      .map((event) => {
        const interval = eventInterval(event, date)
        const start = Math.min(TOTAL_HEIGHT - min, (Math.max(0, interval.start) * HOUR_HEIGHT) / 60)
        const end = Math.min(TOTAL_HEIGHT, Math.max(start + min, (interval.end * HOUR_HEIGHT) / 60 - 1))
        return { start, end, event }
      }),
  )
}

function TimedEvents({ date, events, compact }: { date: string; events: HQEvent[]; compact: boolean }) {
  const { now, today } = useHQ()
  const inspect = useInspectEvent()
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  return (
    <>
      {placeEvents(events, date, compact).map(({ item, column, columns }) => {
        const { event, start, end } = item
        const timing = eventTime(event, date)
        const fullLabel = [event.title, timing, calendarLabel(event)].filter(Boolean).join(' · ')
        return (
          <button
            key={event.id}
            className="planning-event-strip planning-timed-event"
            type="button"
            style={{
              ...itemColor(event.color),
              top: start,
              height: end - start,
              left: (column / columns) * 100 + '%',
              width: 'calc(' + 100 / columns + '% - 2px)',
            }}
            onClick={() => inspect(event)}
            aria-label={
              calendarLabel(event) ? fullLabel : end - start < 43 ? event.title + ', ' + timing : undefined
            }
            title={fullLabel}
          >
            <span>{[event.title, calendarLabel(event)].filter(Boolean).join(' · ')}</span>
            {end - start >= 43 && <span className="planning-grid-timing">{timing}</span>}
          </button>
        )
      })}
      {today === date && (
        <span
          className="planning-current-line"
          aria-hidden="true"
          style={{ top: (nowMinutes / DAY) * 100 + '%' }}
        />
      )}
    </>
  )
}

export function TimeGrid({
  dates,
  compact,
  calendar,
}: {
  dates: string[]
  compact: boolean
  calendar: HQEvent[]
}) {
  const { go, open, today } = useHQ()
  const inspect = useInspectEvent()
  const viewport = useRef<HTMLDivElement>(null)
  const [slot, changeSlot] = useState(INITIAL_HOUR)
  const start = dates[0]
  const days = eventsForDates(calendar, dates).map(({ date, events }) => ({
    date,
    label: dayLabel(date, { weekday: dates.length > 1 ? 'short' : 'long', month: 'short', day: 'numeric' }),
    events,
  }))
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = INITIAL_HOUR * HOUR_HEIGHT
    changeSlot(INITIAL_HOUR)
  }, [start, dates.length])

  function navigate(e: KeyboardEvent<HTMLButtonElement>, current: number) {
    const day = Math.floor(current / 24)
    const hour = current % 24
    const neighbors: Record<string, number> = {
      ArrowUp: hour === 0 ? current : current - 1,
      ArrowDown: hour === 23 ? current : current + 1,
      ArrowLeft: day === 0 ? current : current - 24,
      ArrowRight: day === dates.length - 1 ? current : current + 24,
      Home: day * 24,
      End: day * 24 + 23,
    }
    if (!Object.hasOwn(neighbors, e.key)) return
    e.preventDefault()
    const next = neighbors[e.key]
    changeSlot(next)
    viewport.current?.querySelector<HTMLButtonElement>('[data-planning-slot="' + next + '"]')?.focus()
  }

  return (
    <div
      className="panel planning-time-grid"
      ref={viewport}
      style={{ '--planning-days': days.length, '--planning-hour': HOUR_HEIGHT + 'px' } as CSSProperties}
    >
      <div className="planning-grid-head">
        <div className="planning-grid-tracks">
          <span />
          {days.map(({ date, label }) => (
            <button
              type="button"
              key={date}
              className="planning-day-heading"
              aria-current={date === today ? 'date' : undefined}
              onClick={() => go('calendar', calendarRouteFor('day', date))}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="planning-grid-tracks planning-all-day">
          <span>All day</span>
          {days.map(({ date, events, label }) => (
            <div key={date} className="planning-all-day-events">
              {events
                .filter((event) => event.allDay)
                .map((event) => (
                  <button
                    type="button"
                    className="planning-event-strip"
                    key={event.id}
                    title={[event.title, calendarLabel(event)].filter(Boolean).join(' · ')}
                    style={itemColor(event.color)}
                    onClick={() => inspect(event)}
                  >
                    {[event.title, calendarLabel(event)].filter(Boolean).join(' · ')}
                  </button>
                ))}
              <button
                type="button"
                className="planning-all-day-add"
                aria-label={'Add all-day event on ' + label}
                onClick={() => open({ kind: 'event', date, time: '' })}
              >
                <Plus size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      </div>
      <div className="planning-grid-tracks planning-grid-hours">
        <div className="planning-hour-labels" aria-hidden="true">
          {HOURS.map((hour) => (
            <span key={hour}>{displayTime(timeOf(hour * 60)).replace(':00', '')}</span>
          ))}
        </div>
        {days.map(({ date, label, events }, day) => (
          <div key={date} className="planning-grid-column" role="group" aria-label={label}>
            {HOURS.map((hour) => {
              const time = timeOf(hour * 60)
              const index = day * 24 + hour
              return (
                <button
                  type="button"
                  className="planning-hour-slot"
                  key={hour}
                  tabIndex={index === slot ? 0 : -1}
                  aria-label={'Add event on ' + label + ' at ' + displayTime(time)}
                  data-planning-slot={index}
                  onKeyDown={(e) => navigate(e, index)}
                  onFocus={() => changeSlot(index)}
                  onClick={() => open({ kind: 'event', date, time })}
                />
              )
            })}
            <TimedEvents date={date} events={events} compact={compact} />
          </div>
        ))}
      </div>
    </div>
  )
}
