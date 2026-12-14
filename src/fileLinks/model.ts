import type { Data, HQEvent, Note } from '../types'
import type { FileImport } from '../imports'
import { uniqueEvents } from '../calendarImport'

type LocalRecord = HQEvent | Note
type Collections = Pick<Data, 'notes' | 'events'>
export type LinkedImport = Exclude<FileImport, { kind: 'backup' }>

// Keep a digest of the last imported version. Neither source text nor workspace
// copies belong in the handle database. Missing IDs remain as tombstones so a
// later refresh cannot silently resurrect a record the user removed.
export type Binding = { key: string; id: string; digest: string }
export type Tracking = { kind: LinkedImport['kind']; records: Binding[] }
export type FilePlan = {
  tracking: Tracking
  baseline: string
  writes: LocalRecord[]
  added: number
  changed: number
  duplicates: number
  edited: number
  deleted: number
  absent: number
}

export type UnlinkPlan = Pick<FilePlan, 'tracking' | 'baseline' | 'edited' | 'deleted'> & {
  removable: string[]
}

function rows(data: Collections, kind: Tracking['kind']): LocalRecord[] {
  return kind === 'calendar' ? data.events : data.notes
}

async function digest(value: string) {
  const bytes = new TextEncoder().encode(value)
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
}

// Field order can change on a validated restore. Compare semantic fields, not
// the order in which the browser or importer assembled the object.
function signature(row: LocalRecord, contentOnly = false) {
  return JSON.stringify(
    Object.entries(row)
      .filter(([key, value]) => value !== undefined && (!contentOnly || (key !== 'id' && key !== 'updated')))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  )
}

function sourceKey(row: LocalRecord) {
  if ('text' in row) return 'note'
  if (row.uid) return digest('uid/' + row.uid)
  // Without a UID we cannot safely identify a moved or renamed event. Match
  // only the same occurrence, and leave old copies alone if those fields move.
  return digest(JSON.stringify([row.date, row.time, row.title.trim().toLowerCase(), row.duration]))
}

export async function planFile(
  data: Collections,
  source: LinkedImport,
  previous?: Tracking,
): Promise<FilePlan> {
  if (previous && previous.kind !== source.kind)
    throw new Error('The linked file changed type. Unlink it before linking a different format.')
  const existing = rows(data, source.kind)
  const current = new Map(existing.map((item) => [item.id, item]))
  const records = new Map(previous?.records.map((record) => [record.key, record]))
  const unseen = new Set(records.keys())
  const incoming: LocalRecord[] =
    source.kind === 'note' ? [source.note] : uniqueEvents([], source.result.events)
  const plan: FilePlan = {
    tracking: { kind: source.kind, records: [] },
    baseline: JSON.stringify(existing),
    writes: [],
    added: 0,
    changed: 0,
    edited: 0,
    deleted: 0,
    absent: 0,
    duplicates: source.kind === 'note' ? 0 : source.result.events.length - incoming.length,
  }

  const candidates = (
    await Promise.all(
      incoming.map(async (item) => {
        const key = await sourceKey(item)
        unseen.delete(key)
        const prior = records.get(key)
        if (!prior) return { item, key, added: true }
        const copy = current.get(prior.id)
        if (!copy) {
          plan.deleted++
          return
        }
        if ((await digest(signature(copy))) !== prior.digest) {
          plan.edited++
          return
        }
        if (signature(copy, true) === signature(item, true)) return
        return { item: { ...item, id: prior.id }, key, added: false }
      }),
    )
  ).filter((candidate) => candidate !== undefined)

  // A replacement may retain its own UID. If a replacement is skipped, its
  // existing copy must take part in the duplicate check again.
  let accepted = candidates
  if (source.kind === 'calendar') {
    while (accepted.length) {
      const replacing = new Set(accepted.filter((row) => !row.added).map((row) => row.item.id))
      const keep = data.events.filter((row) => !replacing.has(row.id))
      const unique = new Set(
        uniqueEvents(
          keep,
          accepted.map((candidate) => candidate.item as HQEvent),
        ),
      )
      if (unique.size === accepted.length) break
      accepted = accepted.filter((candidate) => unique.has(candidate.item as HQEvent))
    }
  } else {
    accepted = candidates.filter(
      ({ item }) => !data.notes.some((note) => item.id !== note.id && note.text === (item as Note).text),
    )
  }
  plan.duplicates += candidates.length - accepted.length
  plan.absent = unseen.size

  const saved = await Promise.all(
    accepted.map(async ({ item, key }) => ({ key, id: item.id, digest: await digest(signature(item)) })),
  )
  accepted.forEach(({ item, added }, index) => {
    if (added && current.has(item.id)) throw new Error('A record ID changed. Refresh the file and try again.')
    if (added) plan.added++
    else plan.changed++
    records.set(saved[index].key, saved[index])
    plan.writes.push(item)
  })
  if (existing.length + plan.added > 10000)
    throw new Error('This would exceed 10,000 records. Remove some records and try again.')
  plan.tracking.records = [...records.values()]
  return plan
}

export async function planUnlink(data: Collections, tracking: Tracking): Promise<UnlinkPlan> {
  const existing = rows(data, tracking.kind)
  const current = new Map(existing.map((item) => [item.id, item]))
  const plan: UnlinkPlan = {
    tracking,
    baseline: JSON.stringify(existing),
    removable: [],
    deleted: 0,
    edited: 0,
  }
  await Promise.all(
    tracking.records.map(async (record) => {
      const copy = current.get(record.id)
      if (!copy) plan.deleted++
      else if ((await digest(signature(copy))) === record.digest) plan.removable.push(record.id)
      else plan.edited++
    }),
  )
  return plan
}

export function assertCurrent(data: Collections, plan: FilePlan | UnlinkPlan) {
  if (JSON.stringify(rows(data, plan.tracking.kind)) !== plan.baseline) {
    throw new Error('Your workspace changed during the preview. Close it and try again.')
  }
}

export function applyFilePlan(data: Collections, plan: FilePlan | UnlinkPlan) {
  assertCurrent(data, plan)
  if ('removable' in plan) {
    const remove = new Set(plan.removable)
    if (plan.tracking.kind === 'note') data.notes = data.notes.filter((item) => !remove.has(item.id))
    else data.events = data.events.filter((item) => !remove.has(item.id))
    return
  }
  const existing = rows(data, plan.tracking.kind)
  const positions = new Map(existing.map((item, i) => [item.id, i]))
  for (const item of plan.writes) {
    const index = positions.get(item.id)
    if (index !== undefined) existing[index] = item
    else if (plan.tracking.kind === 'note') existing.unshift(item)
    else existing.push(item)
  }
}
