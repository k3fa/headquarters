import { useState } from 'react'
import { CheckCheck } from 'lucide-react'
import { useHQ } from '../store'
import type { Activity } from '../types'
import { PageTitle } from '../ui'
import { pageNames } from '../utils'
import { activitiesForView, byDay, recentUpdates } from './model'
import { dayLabel, RowTitle, TextFilter } from './shared'

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

export function Updates() {
  const { data, page, go, target, update, today, toast } = useHQ()
  const [query, setQuery] = useState('')
  const archive = page === 'history'
  const records = archive ? data.history : recentUpdates(data, today)
  const areas = [...new Set(records.map((row) => row.page))].sort((a, b) =>
    pageNames[a].localeCompare(pageNames[b]),
  )
  const filter = areas.find((area) => area === target) ?? ''
  const groups = byDay(activitiesForView(records, filter, query))
  const unread = new Set(records.filter((record) => !record.read).map((record) => record.id))

  function markAllRead() {
    update((draft) => {
      for (const item of draft.history) if (unread.has(item.id)) item.read = true
    })
    toast('All updates marked as read', () => {
      update((draft) => {
        for (const item of draft.history) if (unread.has(item.id)) item.read = false
      })
    })
  }

  function visit(record: Activity) {
    if (!archive && !record.read)
      update((draft) => {
        const row = draft.history.find((item) => item.id === record.id)
        if (row) row.read = true
      })
    go(record.page)
  }

  return (
    <div className="feed-page">
      <PageTitle
        title={pageNames[page]}
        subtitle={archive ? 'Changes in this workspace.' : 'Changes from the last seven days.'}
      >
        {!archive && (
          <button className="btn" disabled={!unread.size} onClick={markAllRead}>
            <CheckCheck size={17} />
            Mark all read
          </button>
        )}
      </PageTitle>
      <div className="feed-reading-list">
        <div className="feed-filters">
          <TextFilter label={archive ? 'Search history' : 'Search updates'} {...{ query, setQuery }} />
          <select
            aria-label="Filter by area"
            value={filter}
            onChange={(event) => go(page, event.target.value)}
          >
            <option value="">All areas</option>
            {areas.map((area) => (
              <option key={area} value={area}>
                {pageNames[area]}
              </option>
            ))}
          </select>
          {(query || filter) && (
            <button
              className="feed-link"
              onClick={() => {
                setQuery('')
                go(page)
              }}
            >
              Clear filters
            </button>
          )}
        </div>
        {Array.from(groups, ([date, rows]) => (
          <section className="feed-group" key={date}>
            <h2>{dayLabel(date, today)}</h2>
            {rows.map((row) => (
              <div className="feed-row feed-change" key={row.id}>
                <time dateTime={row.created}>{clock.format(new Date(row.created))}</time>
                <div className="feed-row-body">
                  <RowTitle title={row.title} onClick={() => visit(row)}>
                    {pageNames[row.page]}
                  </RowTitle>
                </div>
                {!archive && !row.read && <span className="feed-unread" role="img" aria-label="Unread" />}
              </div>
            ))}
          </section>
        ))}
        {!groups.size && (
          <div className="empty" role="status">
            {query || filter
              ? 'No changes match these filters.'
              : archive
                ? 'No changes yet.'
                : 'No updates in the last seven days.'}
          </div>
        )}
        {!archive && (
          <button className="feed-link" onClick={() => go('history')}>
            View all history
          </button>
        )}
      </div>
    </div>
  )
}
