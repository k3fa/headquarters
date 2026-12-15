import { CalendarClock, CalendarDays, ClockAlert, Hourglass } from 'lucide-react'
import { useMemo } from 'react'
import { useHQ } from '../store'
import { currentMinute } from '../plan/logic'
import { PageTitle } from '../ui'
import { displayTime, pageNames } from '../utils'
import { BriefPanel, dayLabel, RowTitle } from './shared'
import { attentionGroups, attentionItems, type AttentionItem } from './model'

const reasonIcons = {
  Overdue: ClockAlert,
  Waiting: Hourglass,
  'Due today': CalendarDays,
  'Schedule conflict': CalendarClock,
}

function AttentionRow({
  item,
  brief = false,
  dismissed = false,
}: {
  item: AttentionItem
  brief?: boolean
  dismissed?: boolean
}) {
  const { go, today, open, toast, update } = useHQ()
  const { link, reason, date, time } = item
  const Icon = reasonIcons[reason]
  const info = [
    item.source,
    brief ? reason : '',
    date && reason !== 'Due today' ? dayLabel(date, today) : '',
    link.kind === 'calendar' && link.inProgress ? 'In progress' : time ? displayTime(time) : '',
  ]
    .filter(Boolean)
    .join(' · ')

  function visit() {
    if (link.kind === 'calendar') go('calendar', 'day/' + today)
    else if (link.kind === 'task') open({ kind: 'task', id: link.id })
    else go(link.kind, link.id)
  }

  function setDismissed(hide: boolean) {
    update(
      (draft) => {
        draft.dismissed = draft.dismissed.filter((id) => id !== item.id)
        if (hide) draft.dismissed = [item.id, ...draft.dismissed].slice(0, 10000)
      },
      (hide ? 'Dismissed' : 'Restored') + ' “' + item.title + '”',
      'attention',
    )
  }

  function toggle() {
    setDismissed(!dismissed)
    toast(dismissed ? 'Item restored' : 'Item dismissed', () => setDismissed(dismissed))
  }

  return (
    <div className="feed-row">
      <span className="feed-symbol" data-reason={reason} aria-hidden="true">
        <Icon size={17} />
      </span>
      <div className="feed-row-body">
        <RowTitle title={item.title} onClick={visit}>
          {info}
        </RowTitle>
        {!brief && link.kind === 'calendar' && (
          <div className="feed-conflicts">
            {link.events.map((event) => (
              <button
                key={event.id}
                className="feed-link"
                onClick={() => open({ kind: 'event', id: event.id })}
              >
                {displayTime(event.time)} · {event.title}
              </button>
            ))}
          </div>
        )}
      </div>
      {!brief && (
        <button
          className="feed-dismiss"
          onClick={toggle}
          aria-label={(dismissed ? 'Restore ' : 'Dismiss ') + item.title}
        >
          {dismissed ? 'Restore' : 'Dismiss'}
        </button>
      )}
    </div>
  )
}

export function AttentionPanel() {
  const { data, today, now } = useHQ()
  const minute = currentMinute(now)
  const items = useMemo(() => attentionItems(data, today, false, minute), [data, today, minute])
  return (
    <BriefPanel page="attention" count={items.length}>
      {items.slice(0, 3).map((item) => (
        <AttentionRow key={item.id} item={item} brief />
      ))}
      {!items.length && <div className="empty">You’re caught up for today.</div>}
    </BriefPanel>
  )
}

export function Attention() {
  const { data, today, now, go, target } = useHQ()
  const minute = currentMinute(now)
  const items = useMemo(() => attentionItems(data, today, true, minute), [data, today, minute])
  const dismissed = new Set(data.dismissed)
  const showDismissed = target === 'dismissed'
  const hidden = items.filter((item) => dismissed.has(item.id))
  const visible = showDismissed ? items : items.filter((item) => !dismissed.has(item.id))
  return (
    <div className="feed-page">
      <PageTitle
        title={pageNames.attention}
        subtitle="Tasks, milestones and calendar conflicts still ahead or in progress today."
      >
        {(hidden.length > 0 || showDismissed) && (
          <button className="btn" onClick={() => go('attention', showDismissed ? '' : 'dismissed')}>
            {showDismissed ? 'Hide dismissed' : 'Show dismissed (' + hidden.length + ')'}
          </button>
        )}
      </PageTitle>
      <div className="feed-reading-list">
        {attentionGroups.map((reason) => {
          const rows = visible.filter((item) => item.reason === reason)
          if (!rows.length) return null
          return (
            <section className="feed-group" key={reason}>
              <h2>{reason}</h2>
              {rows.map((item) => (
                <AttentionRow key={item.id} item={item} dismissed={dismissed.has(item.id)} />
              ))}
            </section>
          )
        })}
        {!visible.length && (
          <div className="empty">
            <p>You’re caught up for today.</p>
            <button className="feed-link" onClick={() => go('plan')}>
              View work plan
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
