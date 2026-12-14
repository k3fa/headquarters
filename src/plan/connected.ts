import { useMemo, useSyncExternalStore } from 'react'
import { useSync } from '../sync/context'
import { calendarEvents, dayPlan, originOf } from '../sync/plan'
import type { HQEvent } from '../types'
import { useHQ } from '../store'

// Project only for calendar/plan rendering and local overlap checks. Context
// builders, exporters, editors and backups always receive the original Data.
export function useCalendarEvents(include = true) {
  const { data } = useHQ()
  const { events } = useSync()
  return useMemo(
    () => (include ? calendarEvents(data.events, events) : data.events),
    [include, data.events, events],
  )
}

export function useInspectEvent() {
  const { open } = useHQ()
  const { detail } = useSync()
  return (event: HQEvent) => {
    const item = originOf(event)
    if (item) detail(item)
    else open({ kind: 'event', id: event.id })
  }
}

export function calendarLabel(event: HQEvent) {
  const item = originOf(event)
  return item ? (item.calendar || 'Calendar') + ' · Read only' : ''
}

export const dismissedKey = 'headquarters.plan-dismissed.v1'
const refresh = 'hq:plan-dismissed'

function read() {
  try {
    return localStorage.getItem(dismissedKey) || ''
  } catch {
    return ''
  }
}

function subscribe(listener: () => void) {
  const sync = (e: StorageEvent) => {
    if (e.key === dismissedKey || e.key === null) listener()
  }
  window.addEventListener(refresh, listener)
  window.addEventListener('hq:disconnect', listener)
  window.addEventListener('storage', sync)
  return () => {
    window.removeEventListener(refresh, listener)
    window.removeEventListener('hq:disconnect', listener)
    window.removeEventListener('storage', sync)
  }
}

function parse(raw: string) {
  return new Set(raw.split(',').filter((key) => /^[a-z0-9]+\.[a-z0-9]+$/.test(key)))
}

export function dismissSuggestion(key: string, undo = false) {
  const next = parse(read())
  if (undo) next.delete(key)
  else next.add(key)
  try {
    localStorage.setItem(dismissedKey, Array.from(next).slice(-1000).join(','))
  } catch {
    return false
  }
  window.dispatchEvent(new Event(refresh))
  return true
}

export function useSuggestions(events: HQEvent[]) {
  const { data, now } = useHQ()
  const { mail, files, sources } = useSync()
  const dismissed = useSyncExternalStore(subscribe, read)
  return useMemo(
    () =>
      dayPlan({
        now,
        tasks: data.tasks,
        events,
        mail,
        files,
        sources,
        dismissed: parse(dismissed),
      }),
    [now, data.tasks, events, mail, files, sources, dismissed],
  )
}
