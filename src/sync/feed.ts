import { skipMailbox } from './plan'
import type { SyncedItem } from './types'
import { dateKey } from '../utils'
import { searchKey } from '../searchKey'

const day = 86400000
// The feed never reads mail bodies. Use real timestamps for Latest. For you
// brings the nearest calendar item and an item from each service forward.
export function fromAccounts(items: SyncedItem[], date: Date, latest = false, search = false) {
  const now = date.getTime()
  const byTime = (a: SyncedItem, b: SyncedItem) => b.at - a.at
  const seen = new Set<string>()
  const possible = items.filter((item) => {
    const key = JSON.stringify([
      item.kind,
      item.at,
      searchKey(item.title.trim()),
      item.from,
      item.end,
      item.folder,
    ])
    if (item.kind === 'mail' && skipMailbox(item.mailbox)) return false
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (latest)
    return possible
      .filter((i) => i.at <= now)
      .sort(byTime)
      .slice(0, 40)
  const upcoming = possible
    .filter((i) => i.kind === 'calendar' && (search || ((i.end ?? i.at) > now && i.at < now + day * 7)))
    .sort((a, b) => a.at - b.at)
  const messages = possible
    .filter((i) => i.kind === 'mail' && (search || (i.at <= now && i.at >= now - day * 14)))
    .sort((a, b) => Number(b.unread) - Number(a.unread) || byTime(a, b))
  const documents = possible
    .filter((i) => i.kind === 'drive' && (search || (i.at <= now && i.at >= now - day * 14)))
    .sort(byTime)
  const ranked: SyncedItem[] = []
  for (let i = 0; i < 5; i++)
    for (const group of [upcoming, messages, documents]) {
      if (group[i]) ranked.push(group[i])
    }
  return ranked.slice(0, 5)
}

export function reason(item: SyncedItem, now: Date) {
  if (item.kind === 'mail') return item.unread ? 'Unread' : 'Email'
  const today = dateKey(now) === dateKey(new Date(item.at))
  if (item.kind === 'drive') return today ? 'Edited today' : 'File updated'
  const date = new Date(item.at)
  const label = today ? 'Today' : date.toLocaleDateString(undefined, { dateStyle: 'medium' })
  if (item.allDay) return label + ' · All day'
  if (item.at <= +now && (item.end ?? 0) > +now) return 'In progress'
  const minutes = Math.ceil((item.at - Number(now)) / 60000)
  if (minutes > 0 && minutes < 60) return 'Starts in ' + minutes + ' min'
  return label + ' at ' + date.toLocaleTimeString(undefined, { timeStyle: 'short' })
}
