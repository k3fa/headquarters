import type { Activity, Data, HQEvent, Note, Post } from '../types'
import { addDays, dateKey, pageNames, uid } from '../utils'
import { searchKey } from '../searchKey'
import { isOverdue, remainingConflicts, timedSlotsOn, timeOf } from '../plan/logic'

export const feedTabs = ['For you', 'Latest', 'Saved'] as const
export const categories = ['Personal', 'Projects', 'Interests'] as const
export type FeedFilter = {
  tab: (typeof feedTabs)[number]
  category: '' | Post['category']
  source: string
  hidden: boolean
}
export const defaultFilter: FeedFilter = { tab: 'For you', category: '', source: '', hidden: false }

// A copied note is independent of its original. Keep file names, link
// permissions and the local note identifier out of the post.
export function feedPostFromNote(note: Note): Post {
  return {
    id: uid(),
    title: note.title,
    body: note.text,
    source: 'Notes',
    category: 'Personal',
    url: '',
    created: new Date().toISOString(),
    comments: [],
    hidden: false,
    read: false,
    saved: false,
  }
}

// Check the exact title/body pair once per note, even in a large workspace.
// Include hidden posts so a copied note can't accidentally reappear.
export function alreadyInFeed(posts: Post[]) {
  const bodies = new Map<string, Set<string>>()
  for (const post of posts) {
    const entries = bodies.get(post.title) ?? new Set<string>()
    entries.add(post.body)
    bodies.set(post.title, entries)
  }
  return (note: Note) => bodies.get(note.title)?.has(note.text) ?? false
}

function normalize(value: string) {
  // Feed and History allow unaccented Latin queries. Stripping all Unicode
  // marks would also erase vowel signs in Hindi and voicing in Japanese.
  return searchKey(value.normalize('NFD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1'))
}

function searchTerms(query: string) {
  const terms = normalize(query.trim()).split(/\s+/).filter(Boolean)
  return (...fields: string[]) => {
    if (terms.length === 0) return true
    const haystack = normalize(fields.join(' '))
    return terms.every((term) => haystack.includes(term))
  }
}

function newestFirst(a: { created: string }, b: { created: string }) {
  return Date.parse(b.created) - Date.parse(a.created)
}

export function postsForView(
  posts: Post[],
  filter = defaultFilter,
  query = '',
  preferred: readonly Post['category'][] = [],
) {
  const matches = searchTerms(query)
  const personalize = filter.tab === 'For you' && !filter.hidden && preferred.length > 0
  return posts
    .filter(
      (post) =>
        post.hidden === filter.hidden &&
        (filter.tab !== 'Saved' || post.saved) &&
        (!filter.category || post.category === filter.category) &&
        (!filter.source || post.source === filter.source) &&
        (!query ||
          matches(
            post.title,
            post.source,
            post.category,
            post.body,
            post.url,
            ...post.comments.map((c) => c.text),
          )),
    )
    .sort((a, b) => {
      if (filter.tab === 'For you' && a.read !== b.read) return a.read ? 1 : -1
      if (personalize && a.category !== b.category) {
        const aPreferred = preferred.includes(a.category)
        const bPreferred = preferred.includes(b.category)
        if (aPreferred !== bPreferred) return aPreferred ? -1 : 1
      }
      return newestFirst(a, b)
    })
}

// Keep free text out of the location bar. A representative post ID stands in
// for a source name, which may contain the name of a person or a private file.
const filterPrefix = 'filter/'
export function feedFilterTarget(filter: FeedFilter, posts: Post[]): string {
  const params = new URLSearchParams()
  if (filter.tab !== defaultFilter.tab) params.set('view', filter.tab)
  if (filter.category) params.set('category', filter.category)
  if (filter.hidden) params.set('hidden', '1')
  else if (filter.source) {
    const post = posts.find((p) => !p.hidden && p.source === filter.source)
    if (post) params.set('source', post.id)
  }
  return params.size ? filterPrefix + params : ''
}

export function feedFilterFromTarget(target: string, posts: Post[]): FeedFilter | null {
  if (!target) return defaultFilter
  if (!target.startsWith(filterPrefix)) return null
  const params = new URLSearchParams(target.slice(filterPrefix.length))
  const hidden = params.get('hidden') === '1'
  const sourceId = params.get('source')
  const source = sourceId && !hidden ? posts.find((p) => p.id === sourceId)?.source : ''
  return {
    tab: feedTabs.find((tab) => tab === params.get('view')) ?? defaultFilter.tab,
    category: categories.find((category) => category === params.get('category')) ?? '',
    source: source && posts.some((p) => p.source === source && !p.hidden) ? source : '',
    hidden,
  }
}

export function recentUpdates(data: Pick<Data, 'history'>, today: string) {
  const first = addDays(today, -6)
  return data.history
    .filter((change) => {
      const day = dateKey(new Date(change.created))
      return day >= first && day <= today
    })
    .sort(newestFirst)
}

export function activitiesForView(activities: Activity[], page: string, query: string) {
  const matches = searchTerms(query)
  return activities
    .filter(
      (change) =>
        (!page || page === change.page) &&
        matches(change.title, pageNames[change.page], dateKey(new Date(change.created))),
    )
    .sort(newestFirst)
}

export function byDay(activities: Activity[]) {
  const result = new Map<string, Activity[]>()
  for (const change of activities) {
    const key = dateKey(new Date(change.created))
    if (!result.has(key)) result.set(key, [])
    result.get(key)!.push(change)
  }
  return result
}

export type AttentionReason = 'Overdue' | 'Schedule conflict' | 'Due today' | 'Waiting'
type AttentionLink =
  | { kind: 'task' | 'projects' | 'leadership'; id: string }
  | { kind: 'calendar'; events: HQEvent[]; inProgress: boolean }

export type AttentionItem = {
  id: string
  title: string
  source: string
  date: string
  time: string
  reason: AttentionReason
  link: AttentionLink
}

type AttentionData = Pick<Data, 'tasks' | 'events' | 'projects' | 'goals' | 'dismissed'>

function conflicts(events: HQEvent[], today: string, minute: number): AttentionItem[] {
  const timed = timedSlotsOn(events, today)
  const groups = remainingConflicts(timed, minute)
  if (!groups.length) return []

  // Preserve the original dismissal key when a chain shrinks. Only the
  // signature uses expired slots. Removing past intervals cannot split a
  // connected chain, since all surviving earlier starts overlap at minute.
  const original = new Map<HQEvent, typeof timed>()
  if (timed.some((slot) => slot.end <= minute)) {
    for (const chain of remainingConflicts(timed, 0)) {
      const first = chain.find((slot) => slot.end > minute)
      if (first) original.set(first.event, chain)
    }
  }
  return groups.map((slots) => {
    const group = slots.map((slot) => slot.event)
    const start = Math.max(0, slots[1].start)
    const identity = original.get(group[0]) ?? slots
    const signature = JSON.stringify(identity.map(({ event: e }) => [e.id, e.date, e.time, e.duration]))
    let hash = 2166136261
    for (let j = 0; j < signature.length; j++) hash = Math.imul(hash ^ signature.charCodeAt(j), 16777619)
    return {
      id: 'conflict/' + today + '/' + hash.toString(36),
      title: group.map((event) => event.title).join(' / '),
      source: 'Calendar',
      date: today,
      time: timeOf(start),
      reason: 'Schedule conflict',
      link: { kind: 'calendar', events: group, inProgress: start <= minute },
    }
  })
}

export const attentionGroups: AttentionReason[] = ['Overdue', 'Schedule conflict', 'Waiting', 'Due today']

export function attentionItems(data: AttentionData, today: string, includeDismissed = false, minute = 0) {
  const items = conflicts(data.events, today, minute)
  const coveredTasks = new Set<string>()
  const taskIds = new Set(data.tasks.map((task) => task.id))
  const covered = ({ taskId, done }: { taskId?: string; done: boolean }) =>
    taskId && taskIds.has(taskId) ? coveredTasks.has(taskId) : done
  const projectsById = new Map(data.projects.map((project) => [project.id, project.title]))
  for (const task of data.tasks) {
    if (task.status === 'Done') {
      coveredTasks.add(task.id)
      continue
    }
    const reason = isOverdue(task, today)
      ? 'Overdue'
      : task.status === 'Waiting' && (task.priority || task.date === today)
        ? 'Waiting'
        : task.date === today
          ? 'Due today'
          : null
    if (!reason) continue
    coveredTasks.add(task.id)
    items.push({
      id: ['task', task.id, reason, task.date, task.time].join('/'),
      reason,
      title: task.title,
      source: projectsById.get(task.projectId) || 'Work plan',
      date: task.date,
      time: task.time,
      link: { kind: 'task', id: task.id },
    })
  }
  for (const [kind, parents] of [
    ['projects', data.projects],
    ['leadership', data.goals],
  ] as const) {
    for (const parent of parents) {
      const before = items.length
      for (const milestone of parent.milestones) {
        if (!milestone.date || milestone.date > today) continue
        if (covered(milestone)) continue
        const reason = milestone.date === today ? 'Due today' : 'Overdue'
        items.push({
          id: [kind, parent.id, milestone.id, reason, milestone.date].join('/'),
          reason,
          title: milestone.title,
          source: parent.title,
          date: milestone.date,
          time: '',
          link: { kind, id: parent.id },
        })
      }
      if (!('date' in parent) || !parent.date || parent.date > today || items.length > before) continue
      if (parent.taskId && coveredTasks.has(parent.taskId)) continue
      if (parent.milestones.length && parent.milestones.every(covered)) continue
      const reason = parent.date === today ? 'Due today' : 'Overdue'
      items.push({
        id: ['goal', parent.id, reason, parent.date].join('/'),
        reason,
        title: parent.title,
        source: 'Leadership',
        date: parent.date,
        time: '',
        link: { kind: 'leadership', id: parent.id },
      })
    }
  }
  const dismissed = new Set(data.dismissed)
  return items
    .filter((item) => includeDismissed || !dismissed.has(item.id))
    .sort(
      (a, b) =>
        attentionGroups.indexOf(a.reason) - attentionGroups.indexOf(b.reason) ||
        (a.date || '~').localeCompare(b.date || '~') ||
        (a.time || '24:00').localeCompare(b.time || '24:00') ||
        a.title.localeCompare(b.title),
    )
}
