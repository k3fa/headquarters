import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useHQ } from '../store'
import { SyncEngine } from './engine'
import { queryItems } from './db'
import type { Connection, SyncedItem } from './types'
import type { Cloud } from './bridge'
import { BrowserDialog } from './BrowserDialog'
import './sync.css'

const blank = { events: [] as SyncedItem[], mail: [] as SyncedItem[], files: [] as SyncedItem[] }
type BrowserState = { source?: string; item?: SyncedItem; query?: string }
type SyncContext = typeof blank & {
  sources: Connection[]
  engine: SyncEngine | null
  active: string
  providers: Cloud[]
  revision: number
  issue: boolean
  browse: (source?: string, query?: string) => void
  detail: (item: SyncedItem) => void
}
const Context = createContext<SyncContext | null>(null)
export function useSync() {
  const value = useContext(Context)
  if (!value) throw Error('Missing sync context')
  return value
}
let providers: Cloud[] = []
if (typeof window !== 'undefined')
  window.addEventListener('hq:source-providers', (e) => {
    providers = (e as CustomEvent<unknown[]>).detail.filter(
      (x): x is Cloud => x === 'google' || x === 'microsoft',
    )
  })
export function SyncProvider({ children }: { children: ReactNode }) {
  const { workspaceGeneration: generation, workspaceSaved } = useHQ()
  return (
    <Session key={generation} generation={generation} enabled={workspaceSaved}>
      {children}
    </Session>
  )
}
function Session({
  children,
  generation,
  enabled,
}: {
  children: ReactNode
  generation: string
  enabled: boolean
}) {
  const { ensureCurrent } = useHQ()
  const [options, setOptions] = useState(providers)
  const [engine, setEngine] = useState<SyncEngine | null>(null)
  const [sources, setSources] = useState<Connection[]>([])
  const [active, setActive] = useState('')
  const [revision, revise] = useState(0)
  const [items, setItems] = useState(blank)
  const [issue, fail] = useState(false)
  const [view, show] = useState<BrowserState>()
  useLayoutEffect(() => {
    const refresh = () => setOptions(providers)
    refresh()
    addEventListener('hq:source-providers', refresh)
    return () => removeEventListener('hq:source-providers', refresh)
  }, [])
  useEffect(() => {
    if (!enabled) {
      setEngine(null)
      show(undefined)
      setSources([])
      setItems(blank)
      return
    }
    let live = true
    const manager = new SyncEngine(
      generation,
      ensureCurrent,
      (rows, id) => {
        if (!live) return
        setActive(id)
        setSources((previous) =>
          previous.length === rows.length && previous.every((s, i) => s.revision === rows[i].revision)
            ? previous
            : rows,
        )
      },
      () => {
        if (live) fail(true)
      },
    )
    void manager
      .start()
      .then(() => {
        if (live) {
          setEngine(manager)
          fail(false)
        }
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
      manager.stop()
    }
  }, [enabled, generation, ensureCurrent])
  // Coalesce rapid page commits, without postponing visible results until a
  // large account has finished syncing. Never carry over disconnected items.
  const cache = useRef(new Map<string, string>())
  useEffect(() => {
    const allowed = new Set(sources.map((s) => s.id))
    if ([...cache.current.keys()].some((id) => !allowed.has(id))) {
      setItems(blank)
      show(undefined)
    }
    cache.current = new Map(sources.map((s) => [s.id, s.revision]))
    if (!sources.length) {
      setItems(blank)
      return
    }
    const id = window.setTimeout(() => revise((v) => v + 1), 350)
    return () => clearTimeout(id)
  }, [sources])
  const connected = !!sources.length
  const membership = JSON.stringify(sources.map((s) => s.id))
  useEffect(() => {
    if (!connected) return
    revise((v) => v + 1)
    const id = window.setInterval(() => {
      if (cache.current.size && active) revise((v) => v + 1)
    }, 5000)
    return () => clearInterval(id)
  }, [connected, !!active])
  useEffect(() => {
    if (!connected || !revision) return
    const controller = new AbortController()
    const signal = controller.signal
    void Promise.all([
      queryItems({ kind: 'calendar', limit: Infinity, ascending: true, signal }),
      queryItems({ kind: 'mail', limit: 50, signal }),
      queryItems({ unread: true, limit: 50, signal }),
      queryItems({ kind: 'drive', limit: 30, signal }),
    ])
      .then(([events, recent, unread, files]) => {
        if (signal.aborted) return
        const mail = Array.from(
          new Map([...unread.items, ...recent.items].map((m) => [m.sourceId + '|' + m.id, m])).values(),
        )
        setItems({ events: events.items, mail, files: files.items })
      })
      .catch(() => {
        if (!signal.aborted) fail(true)
      })
    return () => controller.abort()
  }, [connected, revision, membership])
  return (
    <Context.Provider
      value={{
        ...items,
        engine,
        active,
        sources,
        revision,
        providers: options,
        issue,
        browse: (source, query) => show({ source, query }),
        detail: (item) => show({ item }),
      }}
    >
      {children}
      {view && <BrowserDialog {...view} close={() => show(undefined)} />}
    </Context.Provider>
  )
}
