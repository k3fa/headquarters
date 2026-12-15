import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { X } from 'lucide-react'
import { createPortal } from 'react-dom'
import type { AppContext, Page, Modal } from './types'
import { usePersistence, warnings } from './persistence'
import { copyDraft, dateKey, download, pageNames } from './utils'

const HQ = createContext<AppContext | null>(null)
export function useHQ() {
  const store = useContext(HQ)
  if (!store) throw new Error('Missing workspace')
  return store
}
function route() {
  const path = location.hash.slice(1).replace(/^\//, '')
  const [key, ...rest] = path.split('/')
  const page = Object.hasOwn(pageNames, key) ? (key as Page) : 'brief'
  try {
    return { page, target: decodeURIComponent(rest.join('/')) }
  } catch {
    return { page, target: '' }
  }
}
type Toast = { message: string; undo?: () => void }
function activePage() {
  return route().page
}

function Recovery({
  persistence,
  draft,
}: {
  persistence: ReturnType<typeof usePersistence>
  draft: () => string
}) {
  const {
    state: { data, status, raw, problem },
    loadLatest,
    retry,
  } = persistence
  const [copied, setCopied] = useState('')
  const [exportError, setExportError] = useState('')
  function exportCopy() {
    setExportError('')
    try {
      // Recovery must also preserve drafts that currently exceed restore limits.
      download('workspace-copy.json', JSON.stringify(data), 'application/json')
    } catch {
      setExportError('Couldn’t export a copy. Keep this tab open and try exporting again.')
    }
  }
  const [target, setTarget] = useState<Element | null>(null)
  useLayoutEffect(() => {
    const find = () =>
      setTarget(
        document.querySelector('dialog[open] form:not([autocomplete="off"])')?.closest('.dialog-body') ??
          null,
      )
    if (status !== 'replacement') {
      setTarget(null)
      return
    }
    find()
    const observer = new MutationObserver(find)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [status])
  const editor = target?.querySelector<HTMLFormElement>('form:not([autocomplete="off"])') ?? null
  const alert = (
    <div className="storage-warning" role="alert">
      {status === 'pending' && problem ? problem : warnings[status]}{' '}
      {(status === 'damaged' || status === 'unreadable') && raw && (
        <button onClick={() => download('workspace-recovery.json', raw, 'application/json')}>
          Save original
        </button>
      )}
      {status === 'replacement' && (editor || (!target && draft())) && (
        <button type="button" onClick={async () => setCopied(await copyDraft(editor, editor ? '' : draft()))}>
          Copy draft
        </button>
      )}
      <button type="button" onClick={exportCopy}>
        Export a copy
      </button>
      {exportError && <p>{exportError}</p>}
      {status === 'pending' && <button onClick={retry}>Try saving again</button>}
      {status === 'cleared' && <button onClick={retry}>Save on this device</button>}
      {(status === 'conflict' || status === 'replacement') && (
        <button type="button" onClick={loadLatest}>
          Load latest
        </button>
      )}
      {copied && <p>{copied}</p>}
    </div>
  )
  return target ? createPortal(alert, target) : alert
}

export function Store({ children }: { children: ReactNode }) {
  const [now, setNow] = useState(() => new Date())
  const [message, setMessage] = useState<Toast | null>(null)
  const [modal, open] = useState<Modal | null>(null)
  const [prompt, setPrompt] = useState('')
  const [briefDraft, setBriefDraft] = useState('')
  const [{ page, target }, setRoute] = useState(route)
  const [editorRevision, setEditorRevision] = useState(0)
  const reloadEditor = useCallback(() => setEditorRevision((v) => v + 1), [])
  const [session, setSession] = useState(0)
  const chatDraft = useRef('')
  const registerChatDraft = useCallback((text: string) => {
    chatDraft.current = text
  }, [])
  const brief = useRef('')
  useLayoutEffect(() => {
    brief.current = briefDraft
  }, [briefDraft])
  const readDraft = useCallback(() => {
    const name = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      'form[data-draft] input,form[data-draft] textarea',
    )
    if (name) return name.value
    return location.hash.startsWith('#/chat')
      ? chatDraft.current || brief.current
      : brief.current || chatDraft.current
  }, [])
  const hasDraft = useCallback(
    () =>
      !!(
        brief.current ||
        chatDraft.current ||
        document.querySelector('form[data-draft],dialog[open] form:not([autocomplete="off"])')
      ),
    [],
  )
  const resetSession = useCallback(() => {
    setMessage(null)
    open(null)
    setBriefDraft('')
    setPrompt('')
    chatDraft.current = ''
    setSession((v) => v + 1)
  }, [])
  const close = useCallback(() => open(null), [])
  const clearPrompt = useCallback(() => setPrompt(''), [])
  const toast = useCallback((message: string, undo?: () => void) => setMessage({ message, undo }), [])
  const go = useCallback(
    (page: Page, target = '') => {
      close()
      const hash = '#/' + page + (target ? '/' + encodeURIComponent(target) : '')
      if (location.hash !== hash) history.pushState(null, '', hash)
      setRoute({ page, target })
    },
    [close],
  )
  const ask = useCallback(
    (value: string) => {
      setPrompt(value)
      go('chat')
    },
    [go],
  )
  const persistence = usePersistence(toast, hasDraft, resetSession, activePage)
  const {
    state: { data, status },
    update,
    guardedUpdate,
    replaceWorkspace,
    ensureCurrent,
  } = persistence
  useEffect(() => {
    const nav = () => {
      if (document.querySelector('dialog[data-blocking]')) return
      close()
      setRoute(route())
    }
    // Keep the half-minute cadence aligned with local minute boundaries.
    // A fixed interval from launch leaves an expired conflict in the brief
    // while a fresh planner request already sees the next minute.
    let timer: number
    const tick = () => {
      clearTimeout(timer)
      const current = new Date()
      setNow(current)
      timer = window.setTimeout(tick, 30_000 - (current.getTime() % 30_000))
    }
    tick()
    addEventListener('hashchange', nav)
    addEventListener('popstate', nav)
    addEventListener('focus', tick)
    return () => {
      clearTimeout(timer)
      removeEventListener('hashchange', nav)
      removeEventListener('popstate', nav)
      removeEventListener('focus', tick)
    }
  }, [close])
  useEffect(() => {
    if (!message) return
    const t = setTimeout(() => setMessage(null), message.undo ? 9500 : 5000)
    return () => clearTimeout(t)
  }, [message])
  useLayoutEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      document.documentElement.dataset.theme =
        data.theme === 'system' ? (mq.matches ? 'dark' : 'light') : data.theme
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [data.theme])
  useEffect(() => {
    document.title = (data.setupStep ? 'Set up' : pageNames[page]) + ' · Headquarters'
    if (data.setupStep) return
    window.scrollTo({ top: 0 })
    document.querySelector('main')?.focus({ preventScroll: true })
  }, [page, data.setupStep])
  return (
    <HQ.Provider
      value={{
        data,
        page,
        target,
        modal,
        now,
        today: dateKey(now),
        open,
        go,
        close,
        update,
        guardedUpdate,
        replaceWorkspace,
        ensureCurrent,
        registerChatDraft,
        replacementPending: status === 'replacement',
        workspaceGeneration: persistence.state.generation,
        workspaceSaved: status === 'ready',
        editorRevision,
        reloadEditor,
        toast,
        ask,
        prompt,
        clearPrompt,
        briefDraft,
        setBriefDraft,
      }}
    >
      {status !== 'ready' && <Recovery key={status} persistence={persistence} draft={readDraft} />}
      <Fragment key={session}>{children}</Fragment>
      <div className="toast-host" role="status" aria-live="polite">
        {message && (
          <div className="toast">
            {message.message}
            {message.undo && (
              <button
                onClick={() => {
                  setMessage(null)
                  message.undo!()
                }}
              >
                Undo
              </button>
            )}
            <button className="icon-btn" aria-label="Dismiss" onClick={() => setMessage(null)}>
              <X size={17} />
            </button>
          </div>
        )}
      </div>
    </HQ.Provider>
  )
}
