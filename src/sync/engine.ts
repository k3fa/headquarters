import {
  addSources,
  clearSources,
  currentEpoch,
  listSources,
  markError,
  removeSource,
  savePage,
  setPaused,
} from './db'
import { errorCode, forget, groupID, readPage, type NewSource } from './bridge'
import type { Connection } from './types'

const interval = 15 * 60000
const binding = 'headquarters.sync-workspace.v1'
const lock = 'headquarters.sync-accounts.v1'
const dismissals = 'headquarters.plan-dismissed.v1'
async function exclusive<T>(action: () => Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request(lock, action) : action()
}
function clearDismissals() {
  localStorage.removeItem(dismissals)
  window.dispatchEvent(new Event('hq:disconnect'))
}

// A workspace replacement, including a restore of identical data, gets a new
// generation. Never load a cache into a different generation, even after a
// crash between the localStorage commit and IndexedDB cleanup.
export class SyncEngine {
  private stopped = false
  private epoch = ''
  private bus?: BroadcastChannel
  private timer?: number
  private running = false
  private current?: { id: string; controller: AbortController }
  private requested = new Set<string>()
  private retry = new Map<string, number>()
  private last = ''
  private refreshID = 0
  private snapshot: Connection[] = []
  private syncID = ''
  constructor(
    private generation: string,
    private valid: () => boolean,
    private publish: (sources: Connection[], syncID: string) => void,
    private fail: () => void,
  ) {}
  private live = () => !this.stopped && this.valid()
  private matches = () => this.live() && localStorage.getItem(binding) === this.generation
  async start() {
    if (!globalThis.indexedDB) return
    if (typeof BroadcastChannel !== 'undefined') {
      this.bus = new BroadcastChannel(lock)
      this.bus.onmessage = () =>
        void this.refresh()
          .then(() => this.schedule(150))
          .catch(this.fail)
    }
    await exclusive(async () => {
      if (!this.live()) return
      if (!this.matches()) {
        const sources = await listSources()
        if (!this.live()) return
        if (sources.length) {
          const old = await clearSources()
          clearDismissals()
          for (const source of new Map(old.map((s) => [groupID(s), s])).values()) {
            try {
              await forget(source)
            } catch {
              this.fail()
            }
          }
        }
        localStorage.removeItem(binding)
      }
      this.epoch = await currentEpoch()
    })
    if (!this.live()) return
    document.addEventListener('visibilitychange', this.wake)
    window.addEventListener('pageshow', this.wake)
    window.addEventListener('online', this.wake)
    await this.refresh()
    this.schedule(100)
  }
  stop() {
    this.stopped = true
    clearTimeout(this.timer)
    this.current?.controller.abort()
    this.bus?.close()
    document.removeEventListener('visibilitychange', this.wake)
    window.removeEventListener('pageshow', this.wake)
    window.removeEventListener('online', this.wake)
  }
  private wake = () => {
    if (!document.hidden && !this.stopped) {
      for (const s of this.snapshot) if (s.error === 'offline' || s.error === 'busy') this.retry.delete(s.id)
      void this.refresh()
        .then(() => this.schedule(100))
        .catch(this.fail)
    }
  }
  private async refresh(announce = false) {
    if (!this.live()) return
    if (announce) this.bus?.postMessage('changed')
    const seq = ++this.refreshID
    const sources = this.matches() ? await listSources() : []
    if (seq !== this.refreshID || !this.live()) return
    this.snapshot = this.matches() ? sources : []
    if (this.current && !this.snapshot.some((x) => x.id === this.current?.id && !x.paused))
      this.current.controller.abort()
    this.publish(this.snapshot, this.syncID)
  }
  async prepare() {
    if (!this.live() || !this.epoch) throw Error('storage')
    return currentEpoch()
  }
  async connect(input: NewSource[], epoch: string) {
    await exclusive(async () => {
      if (!this.live() || epoch !== (await currentEpoch()) || !this.live()) throw Error('stale')
      localStorage.setItem(binding, this.generation)
      await addSources(input, epoch)
    })
    await this.refresh(true)
    this.now(input)
  }
  async manage(sources: Connection[], action: 'disconnect' | 'resume' | 'pause' | 'sync') {
    if (!this.matches()) throw Error('stale')
    if (action === 'sync') {
      this.now(sources)
      return
    }
    const ids = sources.map((s) => s.id)
    if (this.current && ids.includes(this.current.id)) this.current.controller.abort()
    for (const id of ids) {
      this.requested.delete(id)
      this.retry.delete(id)
    }
    await exclusive(async () => {
      if (!this.matches()) throw Error('stale')
      if (action !== 'disconnect') return setPaused(ids, action === 'pause')
      // Stop reads before invalidating the provider grant. On a failed
      // disconnect leave a paused, removable connection for a later retry.
      await setPaused(ids, true)
      try {
        await forget(sources[0])
        await removeSource(ids)
        clearDismissals()
      } finally {
        await this.refresh(true)
      }
    })
    await this.refresh(true)
    if (action === 'resume') this.now(sources)
  }
  private now(rows: NewSource[]) {
    for (const s of rows) {
      this.requested.add(s.id)
      this.retry.delete(s.id)
    }
    this.schedule(0)
  }
  private schedule(delay: number) {
    if (this.stopped) return
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => void this.tick(), delay)
  }
  private async tick() {
    if (this.running || this.stopped || document.hidden) return
    this.running = true
    let more = false
    try {
      if (document.querySelector('dialog[open][data-blocking]')) {
        // connect() queues a read before React closes its blocking dialog.
        // Keep the queued read on the short timer while the dialog closes.
        more = this.requested.size > 0
        return
      }
      if (!this.matches()) return
      const run = async () => {
        if (!this.matches()) return
        const rows = await listSources()
        if (!this.matches()) return
        const start = rows.findIndex((s) => s.id === this.last) + 1
        // One page per turn. A long mailbox traversal cannot starve calendars.
        const source = [...rows.slice(start), ...rows.slice(0, start)].find((s) => {
          if (s.paused) return false
          if (this.requested.has(s.id)) return true
          if (['expired', 'denied', 'missing', 'storage'].includes(s.error)) return false
          if ((this.retry.get(s.id) ?? 0) > Date.now()) return false
          return !!s.cursor || !!s.error || Date.now() - s.updated >= interval
        })
        if (!source) {
          if (this.syncID) {
            this.syncID = ''
            await this.refresh()
          }
          return
        }
        more = true
        this.last = source.id
        this.requested.delete(source.id)
        const controller = new AbortController()
        this.current = { id: source.id, controller }
        this.syncID = source.id
        this.publish(rows, this.syncID)
        let writing = false
        try {
          if (source.provider !== 'mac' && !navigator.onLine) throw Error('offline')
          const { items, next } = await readPage(source, controller.signal)
          if (controller.signal.aborted || !this.matches()) return
          writing = true
          await savePage(source, items, next)
          this.retry.delete(source.id)
          if (!next) this.syncID = ''
        } catch (error) {
          this.syncID = ''
          if (this.stopped || controller.signal.aborted || !this.matches()) return
          const code = writing ? 'storage' : errorCode(error)
          const restart = !!source.cursor && ['staleCursor', 'invalid', 'invalid_input'].includes(code)
          const delay = restart ? 0 : code === 'busy' ? 3000 : code === 'rate_limited' ? interval : 60000
          this.retry.set(source.id, Date.now() + delay)
          await markError(source, code, restart)
        } finally {
          this.current = undefined
        }
        await this.refresh(true)
      }
      // Prevent duplicate outbound page requests across app windows. The
      // revision check inside savePage also protects browsers without Web Locks.
      if (navigator.locks)
        await navigator.locks.request(lock + '.read', { ifAvailable: true }, (held) =>
          held ? run() : undefined,
        )
      else await run()
    } catch {
      if (!this.stopped) this.fail()
    } finally {
      this.running = false
      this.schedule(more ? 180 : 10000)
    }
  }
}
