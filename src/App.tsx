import { UpdateIntent } from './AppUpdates'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  Bell,
  BellDot,
  BriefcaseBusiness,
  Cable,
  CalendarDays,
  ChevronDown,
  Download,
  FilePenLine,
  FolderKanban,
  History,
  ListChecks,
  Menu,
  MessagesSquare,
  NotebookPen,
  PanelLeft,
  Plus,
  Rss,
  Search,
  Settings as SettingsIcon,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useHQ } from './store'
import type { Page, Editor } from './types'
import { pageNames } from './utils'
import { Brief } from './Brief'
import { Setup } from './Setup'
import { isMacApp } from './desktop'
import { Install } from './Install'
import { DataConnections, ImportDialog, NoteEditor, Notes, Settings } from './DataTools'
import { Finder } from './Search'
import { Calendar, WorkPlan, TaskEditor, EventEditor } from './plan'
import { Projects, ProjectEditor, Career, Leadership } from './workspace'
import { Feed, PostEditor, Attention, Updates } from './feed'
import { recentUpdates } from './feed/model'
import { Connections, ChatPage, useAssistant } from './assistant'

type Link = [Page, LucideIcon]
const daily: Link[] = [
  ['brief', Sun],
  ['chat', MessagesSquare],
  ['feed', Rss],
  ['calendar', CalendarDays],
  ['plan', ListChecks],
]
const workspace: Link[] = [
  ['projects', FolderKanban],
  ['career', BriefcaseBusiness],
  ['leadership', NotebookPen],
  ['updates', BellDot],
  ['history', History],
]
const mobile: Link[] = [daily[0], daily[2], daily[3], daily[4]]
const actions: [Editor, string, LucideIcon][] = [
  ['task', 'Task', ListChecks],
  ['event', 'Event', CalendarDays],
  ['note', 'Note', NotebookPen],
  ['project', 'Project', FolderKanban],
  ['post', 'Feed post', FilePenLine],
]
const screens = {
  brief: Brief,
  attention: Attention,
  feed: Feed,
  calendar: Calendar,
  plan: WorkPlan,
  projects: Projects,
  career: Career,
  leadership: Leadership,
  updates: Updates,
  history: Updates,
  chat: ChatPage,
  settings: Settings,
  notes: Notes,
  connections: () => (
    <Connections>
      <DataConnections />
    </Connections>
  ),
}
const editors = {
  task: TaskEditor,
  event: EventEditor,
  note: NoteEditor,
  project: ProjectEditor,
  import: ImportDialog,
  post: PostEditor,
  search: Finder,
}

function Drawer({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLButtonElement>("button[aria-label='Close menu']")?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      className="side-drawer"
      aria-label="Navigation"
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
      ref={ref}
      onCancel={close}
    >
      {children}
    </dialog>
  )
}
function Rail({
  drawer = false,
  download,
  close,
}: {
  drawer?: boolean
  download: () => void
  close: () => void
}) {
  const { page, go, data } = useHQ()
  const { connected } = useAssistant()
  const name = data.profile.name.trim()
  const initials = name
    .split(/\s+/)
    .map((n) => Array.from(n)[0])
    .slice(0, 2)
    .join('')
    .toUpperCase()
  const navigate = (key: Page) => {
    close()
    go(key)
  }
  const nav = ([key, Icon]: Link) => {
    const active =
      key === page || (key === 'connections' && page === 'notes') || (key === 'brief' && page === 'attention')
    return (
      <button
        key={key}
        className="rail-link"
        aria-current={active ? 'page' : undefined}
        onClick={() => navigate(key)}
        aria-label={pageNames[key]}
        data-label={pageNames[key]}
        title={pageNames[key]}
      >
        <Icon size={18} />
        <span>{pageNames[key]}</span>
        {key === 'connections' && (
          <i
            className={connected ? 'connected' : ''}
            title={connected ? 'Provider connected' : 'No provider connected'}
          />
        )}
      </button>
    )
  }
  return (
    <aside className="main-rail">
      <div className="brand-line">
        <button className="hq-brand" onClick={() => navigate('brief')} aria-label="Headquarters home">
          <img width="27" height="27" src="/hq-mark.svg" alt="" />
          <span>Headquarters</span>
        </button>
        {drawer && (
          <button className="icon-btn" aria-label="Close menu" onClick={close}>
            <X size={19} />
          </button>
        )}
      </div>
      <nav aria-label="Main">
        <div className="rail-section">
          <p>Daily desk</p>
          {daily.map(nav)}
        </div>
        <div className="rail-section">
          <p>Workspace</p>
          {workspace.map(nav)}
        </div>
        <div className="rail-section rail-bottom">
          {nav(['connections', Cable])}
          {!isMacApp() && (
            <button
              className="rail-link"
              title="Download app"
              aria-label="Download app"
              data-label="Download app"
              onClick={() => {
                close()
                download()
              }}
            >
              <Download size={18} />
              <span>Download app</span>
            </button>
          )}
          {nav(['settings', SettingsIcon])}
        </div>
      </nav>
      <button className="avatar-button" title="Workspace settings" onClick={() => navigate('settings')}>
        <span className="avatar">{initials || 'HQ'}</span>
        <span className="profile-name">
          <b>{name || 'My workspace'}</b>
          <small>{data.sample ? 'Sample workspace' : 'Personal workspace'}</small>
        </span>
        <ChevronDown size={15} />
      </button>
    </aside>
  )
}
function NewMenu() {
  const { open, page } = useHQ()
  const [visible, toggle] = useState(false)
  const region = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!visible) return
    function dismiss(e: PointerEvent) {
      if (!region.current?.contains(e.target as Node)) toggle(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        toggle(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [visible])
  useEffect(() => toggle(false), [page])
  return (
    <div
      className="new-menu"
      ref={region}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) toggle(false)
      }}
    >
      <button
        className="new-trigger"
        ref={trigger}
        aria-label="New"
        aria-expanded={visible}
        onClick={() => toggle(!visible)}
      >
        <Plus size={17} />
        <span>New</span>
      </button>
      {visible && (
        <div className="new-actions">
          {actions.map(([kind, label, Icon]) => (
            <button
              key={kind}
              onClick={() => {
                toggle(false)
                trigger.current?.focus()
                open({ kind })
              }}
            >
              <Icon size={17} />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
function collapsedRail() {
  try {
    return localStorage.getItem('hq.collapse') === '1'
  } catch {
    return false
  }
}
export function App() {
  const { data } = useHQ()
  return data.setupStep ? <Setup step={data.setupStep} /> : <Workspace />
}

function Workspace() {
  const { page, data, today, open, modal, go, editorRevision } = useHQ()
  const [check, setCheck] = useState(false)
  useLayoutEffect(() => {
    if (page !== 'settings') setCheck(false)
  }, [page])
  const [compact, setCompact] = useState(collapsedRail)
  const [drawer, setDrawer] = useState(false)
  const [download, setDownload] = useState(false)
  const collapse = () => {
    setCompact(!compact)
    try {
      localStorage.setItem('hq.collapse', compact ? '0' : '1')
    } catch {
      /* keep the preference in memory */
    }
  }
  const unread = recentUpdates(data, today).some((x) => !x.read)
  // Native menu requests can arrive immediately after the first paint.
  useLayoutEffect(() => {
    function keys(e: KeyboardEvent) {
      if (document.querySelector('dialog[open]') || e.isComposing) return
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        open({ kind: 'search' })
      }
    }
    const desktop = matchMedia('(min-width: 981px)')
    const update = () => {
      if (desktop.matches) setDrawer(false)
    }
    desktop.addEventListener('change', update)
    function settings() {
      if (!document.querySelector('dialog[open]')) go('settings')
    }
    function updates(event: Event) {
      if (document.querySelector('dialog[open]')) return
      if (document.querySelector('form[data-draft]') && !document.querySelector('#app-updates')) return
      if (event.type === 'hq:check-updates') setCheck(true)
      const heading = document.querySelector<HTMLElement>('#app-updates')
      if (heading) {
        heading.focus({ preventScroll: true })
        heading.closest('section')?.scrollIntoView({ block: 'center' })
      } else go('settings', 'updates')
    }
    if (isMacApp()) {
      addEventListener('hq:settings', settings)
      addEventListener('hq:updates', updates)
      addEventListener('hq:check-updates', updates)
    }
    addEventListener('keydown', keys)
    return () => {
      removeEventListener('keydown', keys)
      removeEventListener('hq:settings', settings)
      removeEventListener('hq:updates', updates)
      removeEventListener('hq:check-updates', updates)
      desktop.removeEventListener('change', update)
    }
  }, [open, go])
  const View = screens[page]
  const Editor = modal && editors[modal.kind]
  const railProps = { download: () => setDownload(true), close: () => setDrawer(false) }
  return (
    <div className={'hq-app' + (compact ? ' compact-rail' : '')}>
      <a
        href="#main"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault()
          document.querySelector('main')?.focus()
        }}
      >
        Skip to content
      </a>
      <Rail {...railProps} />
      <div className="hq-main">
        <header className="top-nav">
          <button
            className="icon-btn desk-only"
            aria-label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
            onClick={collapse}
          >
            <PanelLeft size={19} />
          </button>
          <button className="icon-btn phone-only" aria-label="Open menu" onClick={() => setDrawer(true)}>
            <Menu size={21} />
          </button>
          <span className="bar-sep" />
          <span className="current-page">{pageNames[page]}</span>
          <button
            className="search-shortcut"
            aria-label="Search Headquarters"
            aria-keyshortcuts="Control+k Meta+k"
            onClick={() => open({ kind: 'search' })}
          >
            <Search size={17} />
            <span>Search</span>
            <kbd
              aria-hidden="true"
              data-keys={/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}
            />
          </button>
          <button
            className="icon-btn bell"
            aria-label={unread ? 'Updates, unread items' : 'Updates'}
            onClick={() => go('updates')}
          >
            <Bell size={19} />
            {unread && <span />}
          </button>
          <span className="bar-sep" />
          <NewMenu />
        </header>
        <main id="main" tabIndex={-1} className={'view view-' + page}>
          <UpdateIntent.Provider value={check ? setCheck : null}>
            <View />
          </UpdateIntent.Provider>
        </main>
      </div>
      <nav className="phone-tabs" aria-label="Primary">
        {mobile.map(([key, Icon], i) => (
          <button key={key} aria-current={key === page ? 'page' : undefined} onClick={() => go(key)}>
            <Icon size={20} />
            {['Brief', 'Feed', 'Calendar', 'Plan'][i]}
          </button>
        ))}
        <button onClick={() => setDrawer(true)}>
          <Menu size={20} />
          More
        </button>
      </nav>
      {drawer && (
        <Drawer close={railProps.close}>
          <Rail drawer {...railProps} />
        </Drawer>
      )}
      {download && <Install onClose={() => setDownload(false)} />}
      {Editor && <Editor key={modal?.kind + ':' + editorRevision} />}
    </div>
  )
}
