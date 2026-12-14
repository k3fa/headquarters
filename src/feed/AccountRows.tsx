import { CalendarDays, Folder, Mail } from 'lucide-react'
import { useHQ } from '../store'
import { useSync } from '../sync/context'
import { caption, useMatches } from '../sync/BrowserDialog'
import { fromAccounts, reason } from '../sync/feed'
import type { SyncedItem } from '../sync/types'
import { RowTitle, Timestamp } from './shared'

export function useAccountFeed(enabled = true, latest = false, query = '', source = '') {
  const { events, mail, files, sources } = useSync()
  const { now } = useHQ()
  const searching = !!query.trim()
  const matches = useMatches(query, enabled && searching, 100, source)
  if (!enabled || !sources.length) return []
  const rows = searching ? (matches?.items ?? []) : [...events, ...mail, ...files]
  return fromAccounts(
    rows.filter((r) => sources.some((s) => s.id === r.sourceId) && (!source || r.sourceId === source)),
    now,
    latest,
    searching,
  )
}

export function AccountRow({ item, compact = false }: { item: SyncedItem; compact?: boolean }) {
  const { now } = useHQ()
  const { sources, detail } = useSync()
  const source = sources.find((s) => s.id === item.sourceId)
  const Icon = { mail: Mail, calendar: CalendarDays, drive: Folder }[item.kind]
  if (!source) return null
  const info = (
    <>
      {source.label} · {reason(item, now)}
      {item.kind !== 'calendar' && (
        <>
          {' '}
          · <Timestamp value={new Date(item.at).toISOString()} />
        </>
      )}
    </>
  )
  return (
    <div className={compact ? 'feed-row' : 'feed-row feed-entry'}>
      <span className="feed-symbol" aria-hidden>
        <Icon size={17} />
      </span>
      <div className="feed-row-body">
        {compact ? (
          <RowTitle title={caption(item)} onClick={() => detail(item)}>
            {info}
          </RowTitle>
        ) : (
          <>
            <div className="feed-caption">{info}</div>
            <h2>
              <button className="feed-title" onClick={() => detail(item)}>
                {caption(item)}
              </button>
            </h2>
          </>
        )}
      </div>
    </div>
  )
}
