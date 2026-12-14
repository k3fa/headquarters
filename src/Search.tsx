import { useState, useRef, useEffect } from 'react'
import { useSync } from './sync/context'
import { caption, kindNames, useMatches } from './sync/BrowserDialog'
import { Search, CornerDownLeft } from 'lucide-react'
import { Dialog } from './ui'
import { useHQ } from './store'
import { pageNames } from './utils'
import { searchKey } from './searchKey'
import type { Page } from './types'
type Choice = { group: string; label: string; select: () => void }
export function Finder() {
  const { go, open, close, data } = useHQ()
  const [q, setQ] = useState('')
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const { detail, sources } = useSync()
  const synced = useMatches(q, !!q.trim(), 12)
  const results: Choice[] = []
  const terms = searchKey(q.trim()).split(/\s+/)
  function group<T>(name: string, items: T[], title: (item: T) => string, select: (item: T) => void) {
    let count = 0
    for (const item of items) {
      const label = title(item)
      const key = searchKey(name + ' ' + label)
      if (!terms.every((term) => key.includes(term))) continue
      results.push({ group: name, label, select: () => select(item) })
      if (++count === 5) break
    }
  }
  const pages = Object.keys(pageNames) as Page[]
  group(
    'Go to',
    pages,
    (p) => pageNames[p],
    (p) => go(p),
  )
  group(
    'Tasks',
    data.tasks,
    (t) => t.title,
    (t) => open({ kind: 'task', id: t.id }),
  )
  group(
    'Calendar',
    data.events,
    (e) => e.title + ' · ' + e.date,
    (e) => open({ kind: 'event', id: e.id }),
  )
  group(
    'Projects',
    data.projects,
    (p) => p.title,
    (p) => go('projects', p.id),
  )
  group(
    'Notes',
    data.notes,
    (n) => n.title,
    (n) => open({ kind: 'note', id: n.id }),
  )
  group(
    'Feed',
    data.posts.filter((p) => !p.hidden),
    (p) => p.title,
    (p) => go('feed', p.id),
  )
  group(
    'Career',
    data.career,
    (e) => e.title,
    (e) => go('career', e.id),
  )
  group(
    'Leadership',
    data.goals,
    (g) => g.title,
    (g) => go('leadership', g.id),
  )
  group(
    'Chats',
    data.chats,
    (c) => c.title,
    (c) => go('chat', c.id),
  )
  for (const kind of ['mail', 'calendar', 'drive'] as const) {
    for (const item of synced?.items.filter((v) => v.kind === kind).slice(0, 5) ?? []) {
      const source = sources.find((s) => s.id === item.sourceId)
      if (source)
        results.push({
          group: kindNames[kind] + ' · Read only',
          label: caption(item) + ' · ' + source.label,
          select: () => {
            close()
            detail(item)
          },
        })
    }
  }
  useEffect(() => {
    if (index >= results.length) setIndex(0)
  }, [index, results.length])
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [index, q])
  return (
    <Dialog title="Search" onClose={close}>
      <label className="hq-search">
        <Search size={18} />
        <input
          value={q}
          placeholder="Search Headquarters…"
          aria-label="Search Headquarters"
          role="combobox"
          aria-expanded={true}
          aria-controls="hq-results"
          aria-activedescendant={results.length ? 'hq-result-' + index : undefined}
          onChange={(e) => {
            setQ(e.target.value)
            setIndex(0)
          }}
          onKeyDown={(e) => {
            if (!results.length || e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              setIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              results[index]?.select()
            }
          }}
        />
      </label>
      <div className="finder-results" ref={list} role="listbox" aria-label="Results" id="hq-results">
        {!results.length && <p className="empty">No matching items</p>}
        {results.map((r, i) => (
          <div role="presentation" key={i}>
            {r.group !== results[i - 1]?.group && <h3 aria-hidden="true">{r.group}</h3>}
            <button
              type="button"
              tabIndex={-1}
              role="option"
              aria-description={r.group}
              aria-selected={index === i}
              id={'hq-result-' + i}
              onClick={r.select}
              onFocus={() => setIndex(i)}
            >
              <span>{r.label}</span>
              {index === i && <CornerDownLeft size={16} />}
            </button>
          </div>
        ))}
      </div>
    </Dialog>
  )
}
