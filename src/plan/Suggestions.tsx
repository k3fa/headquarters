import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useHQ } from '../store'
import { useSync } from '../sync/context'
import type { Suggestion } from '../sync/plan'
import { displayTime } from '../utils'
import { dismissSuggestion, useCalendarEvents, useSuggestions } from './connected'

function SuggestionRow({ row, compact = false }: { row: Suggestion; compact?: boolean }) {
  const { open, today, toast } = useHQ()
  const { detail } = useSync()
  function inspect() {
    if (row.item) detail(row.item)
    else open({ kind: 'task', id: row.task.id })
  }
  function dismiss() {
    if (!dismissSuggestion(row.key)) return toast('Couldn’t save this dismissal. Check device storage.')
    toast('Suggestion dismissed', () => {
      if (!dismissSuggestion(row.key, true)) toast('Couldn’t undo the dismissal. Check device storage.')
    })
  }
  const time =
    row.start && row.end ? displayTime(row.start) + (compact ? '' : ' – ' + displayTime(row.end)) : ''
  return (
    <div className="planning-suggestion">
      {time && <span className="planning-priority-time">{time}</span>}
      <button type="button" className="planning-task-info" onClick={inspect}>
        <span className="planning-row-title" dir="auto">
          {row.title}
        </span>
        <span className="planning-details" dir="auto">
          {row.reason}
        </span>
      </button>
      {!compact && (
        <div className="planning-work-actions">
          {row.item && (
            <button
              type="button"
              className="btn"
              aria-label={'Add task for ' + row.title}
              onClick={() =>
                open({
                  kind: 'task',
                  suggestionKey: row.key,
                  date: today,
                  time: row.start || '',
                  title: row.title,
                })
              }
            >
              Add task
            </button>
          )}
          <button type="button" className="btn" aria-label={'Dismiss ' + row.title} onClick={dismiss}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  )
}

export function BriefSuggestions({ rows }: { rows: Suggestion[] }) {
  return (
    <div className="planning-brief-suggestions">
      <h3>Suggested work</h3>
      {rows.slice(0, 2).map((row) => (
        <SuggestionRow key={row.key} row={row} compact />
      ))}
    </div>
  )
}

export function SuggestedPlan() {
  const rows = useSuggestions(useCalendarEvents())
  const [expanded, setExpanded] = useState(true)
  const scheduled = rows.filter((row) => row.start)
  const unscheduled = rows.filter((row) => !row.start)
  const Arrow = expanded ? ChevronDown : ChevronRight
  return (
    <section
      className="planning-task-section planning-suggestions"
      aria-labelledby="planning-suggestion-heading"
    >
      <h2 id="planning-suggestion-heading">
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <Arrow size={16} aria-hidden />
          Today’s suggested plan
        </button>
      </h2>
      {expanded && (
        <>
          <p className="planning-details">Suggested times fit around your calendar. Nothing is booked.</p>
          {!rows.length && <p>No suggestions for today.</p>}
          {scheduled.map((row) => (
            <SuggestionRow key={row.key} row={row} />
          ))}
          {!!unscheduled.length && (
            <>
              <h3>Unscheduled</h3>
              {unscheduled[0].fullDay && (
                <p className="planning-details">No free time left between 9 AM and 5 PM.</p>
              )}
              {unscheduled.map((row) => (
                <SuggestionRow key={row.key} row={row} />
              ))}
            </>
          )}
        </>
      )}
    </section>
  )
}
