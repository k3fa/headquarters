import { ArrowRight, BellDot, BriefcaseBusiness, BookOpen, Rss, Search, UserRound } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Post } from '../types'
import { useHQ } from '../store'
import { addDays, asDate, dateKey } from '../utils'

export function dayLabel(day: string, today: string) {
  if (day === today) return 'Today'
  if (day === addDays(today, -1)) return 'Yesterday'
  return asDate(day).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: day.slice(0, 4) !== today.slice(0, 4) ? 'numeric' : undefined,
  })
}

export function Timestamp({ value, full = false }: { value: string; full?: boolean }) {
  const { now, today } = useHQ()
  const date = new Date(value)
  const minutes = Math.floor((now.getTime() - date.getTime()) / 60000)
  const label = full
    ? date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
    : minutes < 0 || minutes >= 1440
      ? dayLabel(dateKey(date), today)
      : minutes < 1
        ? 'Just now'
        : minutes < 60
          ? minutes + 'm ago'
          : Math.floor(minutes / 60) + 'h ago'
  return (
    <time dateTime={value} title={date.toLocaleString()}>
      {label}
    </time>
  )
}

export function CategoryIcon({ category }: { category: Post['category'] }) {
  const Icon = { Personal: UserRound, Projects: BriefcaseBusiness, Interests: BookOpen }[category]
  return (
    <span className="feed-symbol" data-category={category} aria-hidden="true">
      <Icon size={17} />
    </span>
  )
}

export function RowTitle({
  title,
  onClick,
  children,
}: {
  title: string
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button className="feed-row-title" onClick={onClick}>
      <span className="feed-title">{title}</span>
      <span className="feed-caption">{children}</span>
    </button>
  )
}

export function TextFilter({
  query,
  setQuery,
  label,
}: {
  query: string
  setQuery: (value: string) => void
  label: string
}) {
  return (
    <label className="feed-search">
      <Search size={16} aria-hidden="true" />
      <input
        type="search"
        placeholder={label}
        aria-label={label}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
    </label>
  )
}

export function BriefPanel({
  page,
  count,
  children,
}: {
  page: 'attention' | 'feed'
  count: number
  children: ReactNode
}) {
  const { go } = useHQ()
  const attention = page === 'attention'
  const title = attention ? 'Needs attention' : 'From your feed'
  const Icon = attention ? BellDot : Rss
  return (
    <section className="panel feed-brief" aria-label={title}>
      <header>
        <h2>
          <Icon size={19} className={attention ? 'feed-amber' : 'feed-blue'} aria-hidden="true" />
          {title}
          <span>{count}</span>
        </h2>
        <button
          className="feed-link"
          aria-label={'View all ' + (attention ? 'items needing attention' : 'feed entries')}
          onClick={() => go(page)}
        >
          View all <ArrowRight size={15} aria-hidden="true" />
        </button>
      </header>
      {children}
    </section>
  )
}
