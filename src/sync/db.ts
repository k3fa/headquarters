import { searchKey } from '../searchKey'
import type { Connection, SyncItem, SyncKind, SyncedItem } from './types'

// Never serialize this data into the user's workspace, AI context or backups.
// Keep message bodies out of the indexes used for Feed, Calendar and Plan.
const dbName = 'headquarters.synced-items.v1'
const all = ['sources', 'items', 'bodies', 'meta']
const uid = () => crypto.randomUUID()
type Source = Pick<Connection, 'id' | 'provider' | 'kind' | 'accountId' | 'label'>
type Row = SyncedItem & { generation: string; unreadFlag?: number }
type Body = { sourceId: string; id: string; text: string; at: number }
type Query = {
  sourceId?: string
  kind?: SyncKind
  search?: string
  from?: number
  until?: number
  offset?: number
  limit?: number
  ascending?: boolean
  unread?: boolean
  signal?: AbortSignal
}
type Results = { items: SyncedItem[]; total: number }

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      const sources = db.createObjectStore('sources', { keyPath: 'id' })
      sources.createIndex('account', ['provider', 'accountId', 'kind'], { unique: true })
      db.createObjectStore('meta').put(uid(), 'epoch')
      db.createObjectStore('bodies', { keyPath: ['sourceId', 'id'] })
      const items = db.createObjectStore('items', { keyPath: ['sourceId', 'id'] })
      items.createIndex('generation', ['sourceId', 'generation'])
      items.createIndex('time', 'at')
      items.createIndex('source', ['sourceId', 'at'])
      items.createIndex('kind', ['kind', 'at'])
      items.createIndex('unread', ['unreadFlag', 'at'])
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('blocked'))
    request.onsuccess = () => resolve(request.result)
  })
}

// Keep dependent requests in callbacks, including on WebKit. No network or
// other asynchronous work may run inside a transaction. Resolve only after
// commit so that quota failures cannot advance a cursor or display a new count.
async function transaction<T>(
  names: string[],
  mode: IDBTransactionMode,
  run: (tx: IDBTransaction, done: (value: T) => void) => void,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const db = await open()
  try {
    signal?.throwIfAborted()
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(names, mode)
      let value: T
      const cancel = () => {
        try {
          tx.abort()
        } catch {
          // Already committing.
        }
      }
      signal?.addEventListener('abort', cancel, { once: true })
      tx.oncomplete = () => {
        signal?.removeEventListener('abort', cancel)
        if (signal?.aborted) reject(signal.reason)
        else resolve(value)
      }
      tx.onabort = () => {
        signal?.removeEventListener('abort', cancel)
        reject(signal?.reason ?? tx.error ?? new Error('stale'))
      }
      try {
        run(tx, (result) => (value = result))
      } catch (error) {
        cancel()
        reject(error)
      }
    })
  } finally {
    db.close()
  }
}

function read<T>(store: string, read: (s: IDBObjectStore) => IDBRequest<T>) {
  return transaction<T>([store], 'readonly', (tx, done) => {
    const request = read(tx.objectStore(store))
    request.onsuccess = () => done(request.result)
  })
}

export function listSources() {
  return read<Connection[]>('sources', (s) => s.getAll())
}

export function currentEpoch() {
  return read<string>('meta', (s) => s.get('epoch'))
}

export function addSources(inputs: Source[], expectedEpoch?: string) {
  return transaction<void>(['sources', 'meta'], 'readwrite', (tx) => {
    const sources = tx.objectStore('sources')
    const epoch = tx.objectStore('meta').get('epoch')
    epoch.onsuccess = () => {
      if (expectedEpoch !== undefined && epoch.result !== expectedEpoch) return tx.abort()
      for (const { id, provider, kind, accountId, label } of inputs) {
        const previous = sources.get(id)
        previous.onsuccess = () => {
          const old: Connection | undefined = previous.result
          if (old && (old.provider !== provider || old.kind !== kind || old.accountId !== accountId))
            return tx.abort()
          const source: Connection = {
            id,
            provider,
            kind,
            accountId,
            label,
            paused: false,
            error: '',
            revision: uid(),
            generation: old?.generation ?? uid(),
            cursor: old?.cursor ?? '',
            count: old?.count ?? 0,
            updated: old?.updated ?? 0,
          }
          sources.put(source)
        }
      }
    }
  })
}

export function setPaused(ids: string | string[], paused: boolean) {
  return transaction<void>(['sources'], 'readwrite', (tx) => {
    const sources = tx.objectStore('sources')
    for (const id of [ids].flat()) {
      const previous = sources.get(id)
      previous.onsuccess = () => {
        if (previous.result) sources.put({ ...previous.result, paused, revision: uid() })
      }
    }
  })
}

// Arrays sort after strings, so this bounds every [sourceId, string] key
// without assuming anything about the provider's item ID encoding.
const forSource = (id: string) => IDBKeyRange.bound([id], [id, []])

export function removeSource(ids: string | string[]) {
  return transaction<void>(all, 'readwrite', (tx) => {
    for (const id of [ids].flat()) {
      tx.objectStore('sources').delete(id)
      tx.objectStore('items').delete(forSource(id))
      tx.objectStore('bodies').delete(forSource(id))
    }
    tx.objectStore('meta').put(uid(), 'epoch')
  })
}

export async function clearSources(): Promise<Connection[]> {
  if (!globalThis.indexedDB) return []
  return transaction<Connection[]>(all, 'readwrite', (tx, done) => {
    const previous = tx.objectStore('sources').getAll()
    previous.onsuccess = () => done(previous.result)
    for (const name of ['sources', 'items', 'bodies']) tx.objectStore(name).clear()
    tx.objectStore('meta').put(uid(), 'epoch')
  })
}

// The revision is the lease the page reader acquired before awaiting I/O.
// A newer page, pause, disconnect/reconnect or reset invalidates that lease.
function modify(
  expected: Connection,
  write: (tx: IDBTransaction, source: Connection, commit: () => void) => void,
) {
  return transaction<Connection | null>(all, 'readwrite', (tx, done) => {
    const sources = tx.objectStore('sources')
    const previous = sources.get(expected.id)
    previous.onsuccess = () => {
      const source: Connection | undefined = previous.result
      if (!source || source.paused || source.revision !== expected.revision) return done(null)
      source.revision = uid()
      write(tx, source, () => {
        sources.put(source)
        done(source)
      })
    }
  })
}

export function markError(expected: Connection, error: string, restart = false) {
  return modify(expected, (_, source, commit) => {
    source.error = error
    if (restart) {
      // The provider rejected the cursor. Keep the cached rows visible until
      // a fresh traversal succeeds, including any partial previous generation.
      source.cursor = ''
      source.generation = uid()
    }
    commit()
  })
}

export function savePage(expected: Connection, page: SyncItem[], next: string) {
  return modify(expected, (tx, source, commit) => {
    const { id: sourceId, kind, generation } = source
    const items = tx.objectStore('items')
    const bodies = tx.objectStore('bodies')
    for (const { text, ...item } of page) {
      const row: Row = { ...item, sourceId, kind, generation }
      if (kind === 'mail') {
        row.unreadFlag = item.unread ? 1 : 0
        if (text) bodies.put({ sourceId, id: item.id, text, at: item.at })
        else bodies.delete([sourceId, item.id])
      }
      items.put(row)
    }
    source.cursor = next
    source.error = ''
    const updateCount = () => {
      const count = items.count(forSource(sourceId))
      count.onsuccess = () => {
        source.count = count.result
        commit()
      }
    }
    if (next) return updateCount()

    // Only the last successful page proves older rows are absent. Two
    // disjoint ranges avoid reading back an entire unchanged mailbox.
    source.updated = Date.now()
    source.generation = uid()
    const index = items.index('generation')
    const boundary = [sourceId, generation]
    let pending = 2
    for (const range of [
      IDBKeyRange.bound([sourceId], boundary, false, true),
      IDBKeyRange.bound(boundary, [sourceId, []], true),
    ]) {
      // A remote account can become empty in one refresh. Even then,
      // bound the number of keys and queued writes held at a time.
      const sweep = () => {
        const stale = index.getAllKeys(range, 256)
        stale.onsuccess = () => {
          for (const key of stale.result) {
            items.delete(key)
            if (kind === 'mail') bodies.delete(key)
          }
          if (stale.result.length === 256) sweep()
          else if (!--pending) updateCount()
        }
      }
      sweep()
    }
  })
}

function summary({ generation: _generation, unreadFlag: _flag, ...item }: Row): SyncedItem {
  return item
}

export function getItem(sourceId: string, id: string) {
  return transaction<SyncedItem | undefined>(['items', 'bodies'], 'readonly', (tx, done) => {
    const key = [sourceId, id]
    const row = tx.objectStore('items').get(key)
    row.onsuccess = () => {
      if (!row.result) return done(undefined)
      const item = summary(row.result)
      if (item.kind !== 'mail') return done(item)
      const body = tx.objectStore('bodies').get(key)
      body.onsuccess = () => done({ ...item, text: body.result?.text ?? '' })
    }
  })
}

// Body matching is an explicit search operation. Batches bound peak memory
// and avoid issuing a separate IndexedDB request per email. Only matching
// keys live past each batch, never the message text.
function matchBodies(tx: IDBTransaction, options: Query, needle: string, done: (keys: Set<string>) => void) {
  const keys = new Set<string>()
  const { sourceId, kind, from = -Infinity, until = Infinity } = options
  if (!needle || (kind && kind !== 'mail')) return done(keys)
  const store = tx.objectStore('bodies')
  function scan(range?: IDBKeyRange) {
    const batch = store.getAll(range, 128)
    batch.onsuccess = () => {
      // A success event can be queued before cancellation but delivered
      // after abort(). Do not start another batch or cursor in that state.
      if (options.signal?.aborted) return
      const rows: Body[] = batch.result
      for (const row of rows) {
        if (row.at >= from && row.at < until && searchKey(row.text).includes(needle))
          keys.add(JSON.stringify([row.sourceId, row.id]))
      }
      if (rows.length < 128) return done(keys)
      const last = rows[rows.length - 1]
      const after = [last.sourceId, last.id]
      scan(sourceId ? IDBKeyRange.bound(after, [sourceId, []], true) : IDBKeyRange.lowerBound(after, true))
    }
  }
  scan(sourceId ? forSource(sourceId) : undefined)
}

export async function queryItems(options: Query = {}): Promise<Results> {
  const { sourceId, kind, from = -Infinity, until = Infinity, ascending, unread, signal } = options
  const limit = Math.max(0, options.limit ?? 40)
  const offset = Math.max(0, options.offset ?? 0)
  const results: Results = { items: [], total: 0 }
  if (!(from < until) || (unread !== undefined && kind && kind !== 'mail')) return results
  const needle = searchKey(options.search?.trim() ?? '')
  const overlaps = kind === 'calendar' && Number.isFinite(from)
  const lower = overlaps ? -Infinity : from
  const name = sourceId ? 'source' : unread !== undefined ? 'unread' : kind ? 'kind' : 'time'
  const timeKey = (at: number) => {
    if (sourceId) return [sourceId, at]
    if (unread !== undefined) return [Number(unread), at]
    if (kind) return [kind, at]
    return at
  }
  const range = IDBKeyRange.bound(timeKey(lower), timeKey(until), false, true)
  const filter = !!needle || overlaps || !!(sourceId && (kind || unread !== undefined))
  return transaction<Results>(
    ['items', 'bodies'],
    'readonly',
    (tx, done) => {
      const index = tx.objectStore('items').index(name)
      if (!filter && !offset && limit === Infinity) {
        // Calendar requests every event to derive the local schedule.
        // Load the compact summaries in one indexed range read.
        const rows = index.getAll(range)
        rows.onsuccess = () => {
          const items = rows.result.map(summary)
          done({ items: ascending ? items : items.reverse(), total: items.length })
        }
        return
      }
      if (!filter) {
        const count = index.count(range)
        count.onsuccess = () => {
          results.total = count.result
        }
      }
      matchBodies(tx, options, needle, (matches) => {
        const request = index.openCursor(range, ascending ? 'next' : 'prev')
        let skip = filter ? 0 : offset
        request.onsuccess = () => {
          if (signal?.aborted) return
          const cursor = request.result
          if (!cursor || (!filter && results.items.length >= limit)) return done(results)
          if (skip) {
            cursor.advance(skip)
            skip = 0
            return
          }
          const row: Row = cursor.value
          if (filter) {
            const hit =
              (!kind || row.kind === kind) &&
              (unread === undefined || (row.kind === 'mail' && !!row.unread === unread)) &&
              (!overlaps || row.at >= from || (row.end ?? row.at) > from) &&
              (!needle ||
                matches.has(JSON.stringify(cursor.primaryKey)) ||
                searchKey(
                  [row.title, row.from, row.mailbox, row.location, row.calendar, row.folder].join(' '),
                ).includes(needle))
            if (!hit) return cursor.continue()
            results.total++
            if (results.total <= offset || results.items.length >= limit) return cursor.continue()
          }
          results.items.push(summary(row))
          cursor.continue()
        }
      })
    },
    signal,
  )
}
