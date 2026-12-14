import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CalendarDays, Folder, Mail, ArrowLeft, ChevronRight } from 'lucide-react'
import { Dialog } from '../ui'
import { useSync } from './context'
import { getItem, queryItems } from './db'
import { names } from './bridge'
import type { SyncedItem, SyncKind } from './types'

const icons = { mail: Mail, drive: Folder, calendar: CalendarDays }
export const kindNames = { mail: 'Email', drive: 'Files', calendar: 'Events' }
export const caption = (item: SyncedItem) =>
  item.title.trim() || { mail: 'No subject', calendar: 'Untitled event', drive: 'Untitled file' }[item.kind]
export const itemKey = (item: SyncedItem) => JSON.stringify([item.sourceId, item.id])
const time = (at: number, allDay = false) =>
  new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: allDay ? undefined : 'short' })
function meta(item: SyncedItem) {
  const { at, end, allDay } = item
  if (item.kind === 'calendar') {
    const first = time(at, allDay)
    const last = end && time(end - (allDay ? 1 : 0), allDay)
    return [
      item.calendar,
      first + (last && last !== first ? ' – ' + last : '') + (allDay ? ' · All day' : ''),
      item.location,
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return item.kind === 'mail'
    ? [item.from, item.mailbox, time(at), item.unread ? 'Unread' : ''].filter(Boolean).join(' · ')
    : [item.folder, 'Modified ' + time(at)].filter(Boolean).join(' · ')
}

export function useMatches(
  search: string,
  enabled: boolean,
  limit = 5,
  sourceId = '',
  kind: SyncKind | '' = '',
) {
  const { sources, revision } = useSync()
  const [result, set] = useState<{ key: string; items: SyncedItem[]; total: number; failed?: boolean }>()
  const key = JSON.stringify([search, sourceId, kind])
  const active = enabled && sources.length > 0
  useEffect(() => {
    if (!active) {
      set(undefined)
      return
    }
    const controller = new AbortController()
    const id = setTimeout(
      () => {
        void queryItems({
          search,
          sourceId: sourceId || undefined,
          kind: kind || undefined,
          limit,
          signal: controller.signal,
        })
          .then((v) => {
            if (!controller.signal.aborted) set({ key, ...v })
          })
          .catch(() => {
            if (!controller.signal.aborted) set({ key, items: [], total: 0, failed: true })
          })
      },
      search ? 180 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(id)
    }
  }, [active, search, key, kind, sourceId, limit, revision])
  return active && result?.key === key ? result : undefined
}

export function BrowserDialog({
  item,
  query,
  source,
  close,
}: {
  item?: SyncedItem
  query?: string
  source?: string
  close: () => void
}) {
  const { sources, revision, engine } = useSync()
  const [selected, select] = useState(item)
  const [loaded, load] = useState<SyncedItem | null>()
  const [text, setText] = useState(query ?? '')
  const [origin, filter] = useState(source ?? '')
  const [kind, choose] = useState<SyncKind | ''>('')
  const [limit, more] = useState(40)
  const rows = useMatches(text, !item, limit, origin, kind)
  const list = useRef<HTMLDivElement>(null)
  const appended = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (limit === 40) appended.current = null
    if (appended.current === null || !rows || selected) return
    const row = list.current?.querySelectorAll('button')[appended.current]
    if (row) {
      row.focus({ preventScroll: true })
      row.scrollIntoView({ block: 'nearest' })
      appended.current = null
    }
  }, [rows, selected, limit])
  const button = useRef<HTMLButtonElement | null>(null)
  const back = useRef<HTMLButtonElement>(null)
  const scroll = useRef(0)
  const target = selected?.sourceId ?? origin
  const related = sources.find((s) => s.id === target)
  useEffect(() => {
    if (!selected) return
    let live = true
    void getItem(selected.sourceId, selected.id)
      .then((v) => {
        if (live) load(v ?? null)
      })
      .catch(() => {
        if (live) load(null)
      })
    return () => {
      live = false
    }
  }, [selected, revision])
  useLayoutEffect(() => {
    if (selected) {
      back.current?.focus()
      return
    }
    const row = button.current
    if (row) {
      const parent = row.closest('dialog')
      if (parent) parent.scrollTop = scroll.current
      row.focus({ preventScroll: true })
    }
  }, [selected])
  return (
    <Dialog wide title={selected ? names[selected.kind] + ' · Read only' : 'Synced items'} onClose={close}>
      <div className="hq-ai-copy sync-copy">
        {selected && !item && (
          <button
            ref={back}
            className="hq-ai-link"
            onClick={() => {
              select(undefined)
              load(undefined)
            }}
          >
            <ArrowLeft aria-hidden size={15} /> Back
          </button>
        )}
        {related?.error && (
          <p className="muted">
            {related.updated ? 'Showing items from ' + time(related.updated) : 'Sync interrupted.'}{' '}
            {!related.paused && (
              <button
                className="hq-ai-link"
                onClick={() => void engine?.manage([related], 'sync').catch(() => {})}
              >
                Retry
              </button>
            )}
          </p>
        )}
        {selected ? (
          <>
            <h3>{caption(loaded ?? selected)}</h3>
            <p className="muted">
              {related?.label} · {meta(loaded ?? selected)}
            </p>
            {loaded === null ? (
              <p role="alert">This item is no longer available.</p>
            ) : (
              selected.kind === 'mail' && (
                <p className="sync-body">{loaded ? loaded.text || 'No plain text available.' : 'Loading…'}</p>
              )
            )}
          </>
        ) : null}
        {!item && (
          <div hidden={!!selected}>
            <div className="sync-filters">
              <input
                type="search"
                placeholder="Search synced items"
                aria-label="Search synced items"
                value={text}
                onChange={(e) => {
                  setText(e.target.value)
                  more(40)
                }}
              />
              <select
                value={origin}
                aria-label="Filter by source"
                onChange={(e) => {
                  filter(e.target.value)
                  more(40)
                }}
              >
                <option value="">All sources</option>
                {sources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label} · {names[s.kind]}
                  </option>
                ))}
              </select>
              <select
                value={kind}
                aria-label="Filter by type"
                onChange={(e) => {
                  choose(e.target.value as SyncKind | '')
                  more(40)
                }}
              >
                <option value="">All items</option>
                {Object.entries(kindNames).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <p role="status" className="muted">
              {!rows
                ? 'Loading…'
                : rows.failed
                  ? 'Couldn’t search saved items. Try again.'
                  : rows.total
                    ? rows.total.toLocaleString() + (rows.total === 1 ? ' item' : ' items')
                    : text || kind || origin
                      ? 'No results. Try another search or clear the filters.'
                      : 'No synced items yet.'}
            </p>
            <div ref={list} className="data-rows">
              {rows?.items.map((row) => {
                const Icon = icons[row.kind]
                const account = sources.find((s) => s.id === row.sourceId)
                return (
                  account && (
                    <button
                      key={itemKey(row)}
                      onClick={(e) => {
                        button.current = e.currentTarget
                        scroll.current = e.currentTarget.closest('dialog')?.scrollTop ?? 0
                        select(row)
                      }}
                    >
                      <Icon aria-hidden />
                      <span>
                        <b>{caption(row)}</b>
                        <small>
                          {account.label} · {meta(row)}
                        </small>
                      </span>
                      <ChevronRight aria-hidden />
                    </button>
                  )
                )
              })}
            </div>
            {rows && rows.total > rows.items.length && (
              <button
                className="btn"
                disabled={limit > rows.items.length}
                onClick={() => {
                  appended.current = rows.items.length
                  more(limit + 40)
                }}
              >
                Show more
              </button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}
