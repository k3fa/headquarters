import { Plus } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { useHQ } from '../store'
import type { HQEvent } from '../types'
import { displayTime } from '../utils'
import { partitionIntervals } from './calendarMath'
import { calendarRouteFor, DAY, endFields, eventInterval, eventsForDates, timeOf } from './logic'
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

// The strips are clipped to the visible day. A preview names the full event,
// including the original dates if it crosses midnight.
function overnightRange(event: HQEvent) {
  if (eventInterval(event, event.date).end < DAY) return
  const { endDate, endTime } = endFields(event.date, event.time, event.duration, false)
  const format: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: event.date.slice(0, 4) !== endDate.slice(0, 4) ? 'numeric' : undefined,
  }
  const dated = (day: string, time: string) => dayLabel(day, format) + ', ' + displayTime(time)
  return [dated(event.date, event.time), dated(endDate, endTime)]
}

type Preview = { anchor: HTMLButtonElement; event: HQEvent; range: string; source: string }

function useWeekPreview(calendar: HQEvent[], start: string) {
  const [active, setActive] = useState<Preview>()
  const box = useRef<HTMLDivElement>(null)
  const delay = useRef<number | undefined>(undefined)
  const hold = () => window.clearTimeout(delay.current)
  const hide = () => {
    hold()
    setActive(undefined)
  }
  function leave() {
    // Allow the pointer to cross the small gap into the preview.
    hold()
    delay.current = window.setTimeout(hide, 160)
  }

  useLayoutEffect(() => {
    hide()
    return hold
  }, [calendar, start])
  useLayoutEffect(() => {
    if (!active || !box.current) return
    const el = box.current
    const rect = active.anchor.getBoundingClientRect()
    // The grid scrolls under a pinned header. Anchor to the part the user can
    // see so a tall event never puts its own preview under the pointer.
    const grid = active.anchor.closest('.planning-time-grid')
    const head = grid?.querySelector('.planning-grid-head')
    const top = Math.max(0, rect.top, head?.getBoundingClientRect().bottom ?? 0)
    const bottom = Math.min(innerHeight, rect.bottom, grid?.getBoundingClientRect().bottom ?? innerHeight)
    const clamp = (n: number, limit: number) => Math.max(12, Math.min(n, limit - 12))
    el.style.maxWidth = ''
    const { width, height } = el.getBoundingClientRect()
    const above = top - height - 6
    let left = clamp(rect.left, innerWidth - width)
    let y = above >= 12 ? above : bottom + 6
    if (y + height > innerHeight - 12) {
      const right = innerWidth - rect.right
      const space = Math.max(rect.left, right) - 18
      el.style.maxWidth = Math.min(width, space) + 'px'
      const size = el.getBoundingClientRect()
      left = right >= rect.left ? rect.right + 6 : rect.left - size.width - 6
      y = clamp((top + bottom - size.height) / 2, innerHeight - size.height)
    }
    el.style.left = left + 'px'
    el.style.top = y + 'px'
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') hide()
    }
    const scroll = () => {
      // Tab can queue a scroll event before this preview even exists. Only
      // dismiss if the anchor actually moved after the preview was placed.
      const current = active.anchor.getBoundingClientRect()
      if (current.top !== rect.top || current.left !== rect.left) hide()
    }
    window.addEventListener('keydown', escape)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', hide)
    window.addEventListener('blur', hide)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', hide)
      window.removeEventListener('blur', hide)
    }
  }, [active])

  return {
    show(preview: Preview) {
      hold()
      setActive(preview)
    },
    hide,
    leave,
    // Full text is already on the button for assistive technology.
    content:
      active &&
      createPortal(
        <div
          ref={box}
          aria-hidden="true"
          className="planning-week-preview"
          onPointerEnter={hold}
          onPointerLeave={leave}
        >
          <strong>{active.event.title}</strong>
          <span>{active.range}</span>
          {active.source && <span>{active.source}</span>}
        </div>,
        document.body,
      ),
  }
}

function TimedEvents({
  date,
  events,
  compact,
  preview,
}: {
  date: string
  events: HQEvent[]
  compact: boolean
  preview?: ReturnType<typeof useWeekPreview>
}) {
  const { now, today } = useHQ()
  const inspect = useInspectEvent()
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  return (
    <>
      {placeEvents(events, date, compact).map(({ item, column, columns }) => {
        const { event, start, end } = item
        const timing = eventTime(event, date)
        const source = calendarLabel(event)
        const title = [event.title, source].filter(Boolean).join(' · ')
        const overnight = preview && overnightRange(event)
        const range = overnight ? overnight.join(' – ') : timing
        const showTime = end - start >= 43
        // Keep the visible label first for voice control. Add the complete
        // overnight span when this strip only represents part of the event.
        const label = overnight
          ? title + (showTime ? ' ' + timing + '. Full event, ' : ' ') + overnight.join(' to ')
          : title + ' ' + timing
        const reveal = (anchor: HTMLButtonElement) => preview?.show({ anchor, event, range, source })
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
            onPointerEnter={(e) => {
              if (e.pointerType !== 'touch') reveal(e.currentTarget)
            }}
            onPointerLeave={preview?.leave}
            onFocus={(e) => {
              if (e.currentTarget.matches(':focus-visible')) reveal(e.currentTarget)
            }}
            onBlur={preview?.hide}
            onClick={() => {
              preview?.hide()
              inspect(event)
            }}
            aria-label={showTime && !overnight ? undefined : label}
            title={preview ? undefined : [event.title, timing, source].filter(Boolean).join(' · ')}
          >
            <span>{title}</span> {showTime && <span className="planning-grid-timing">{timing}</span>}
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
  const preview = useWeekPreview(calendar, start)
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
      {dates.length > 1 && preview.content}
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
            <TimedEvents
              date={date}
              events={events}
              compact={compact}
              preview={dates.length > 1 ? preview : undefined}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
