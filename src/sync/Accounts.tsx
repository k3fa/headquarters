import { useEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronRight, Cloud, Folder, Mail, Plus, type LucideIcon } from 'lucide-react'
import { macBridge, nativeRequest } from '../desktop'
import { useHQ } from '../store'
import { Dialog } from '../ui'
import {
  accounts,
  brands,
  choice,
  errorCode,
  forget,
  groupID,
  kinds,
  labels,
  names,
  problem,
  signIn,
  source,
  type Choice,
  type Cloud as OAuth,
  type NewSource,
} from './bridge'
import { useSync } from './context'
import type { Connection, SyncKind } from './types'

type Add = 'system' | 'folder' | OAuth
const icons = { mail: Mail, calendar: CalendarDays, drive: Folder }
const serviceNames = {
  google: { mail: 'Gmail', calendar: 'Google Calendar', drive: 'Google Drive' },
  microsoft: { mail: 'Outlook mail', calendar: 'Outlook calendars', drive: 'OneDrive' },
}
const titles = {
  system: 'Connect mail and calendars',
  folder: 'Connect a Drive folder',
  google: 'Sign in with Google',
  microsoft: 'Sign in with Microsoft',
}
const scope = (kind: SyncKind, mac: boolean) =>
  kind === 'mail'
    ? 'All mailboxes, including sent, junk and deleted mail where available. Up to 20,000 characters per message. No attachments.' +
      (mac ? ' Keep Mail open for syncing.' : '')
    : kind === 'calendar'
      ? 'All calendars in this account, from about two years ago through the next two years.'
      : mac
        ? 'File names, folders and modification dates in this folder and its subfolders. Hidden files, links and packages are skipped. No file contents.'
        : 'File names, available folder information and modification dates. No file contents.'
const when = (at: number) =>
  new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function Row({
  icon: Icon,
  title,
  subtitle,
  click,
}: {
  icon: LucideIcon
  title: string
  subtitle: string
  click: () => void
}) {
  return (
    <button type="button" onClick={click}>
      <Icon aria-hidden />
      <span>
        <b>{title}</b>
        <small>{subtitle}</small>
      </span>
      <ChevronRight aria-hidden />
    </button>
  )
}

function last(s: Connection) {
  return s.updated ? 'Updated ' + when(s.updated) : 'Waiting for first sync'
}
function status(s: Connection, active: string) {
  if (s.paused) return 'Paused · ' + last(s)
  if (s.id === active || (!s.error && s.cursor)) return 'Syncing…'
  if (s.error === 'expired') return 'Sign in again'
  if (s.error) return 'Couldn’t refresh' + (s.updated ? ' · Last updated ' + when(s.updated) : '')
  return last(s)
}
function count(s: Connection) {
  return s.count.toLocaleString() + ' ' + labels[s.kind] + (s.count === 1 ? '' : 's')
}

export function Accounts() {
  const { sources, active, providers, browse, issue } = useSync()
  const mac = !!macBridge()
  const [add, setAdd] = useState<Add>()
  const [manage, setManage] = useState('')
  const groups = new Map<string, Connection[]>()
  for (const s of sources) groups.set(groupID(s), [...(groups.get(groupID(s)) ?? []), s])
  const group = groups.get(manage)
  if (!mac && !providers.length && !sources.length) return null
  const choices = (
    <div className="panel data-rows">
      {providers.map((p) => (
        <Row
          key={p}
          icon={Cloud}
          title={titles[p]}
          subtitle={Object.values(serviceNames[p]).join(' · ')}
          click={() => setAdd(p)}
        />
      ))}
      {mac && (
        <>
          <Row
            icon={Mail}
            title={titles.system}
            subtitle="Use accounts on this Mac or sign in through Internet Accounts."
            click={() => setAdd('system')}
          />
          <Row
            icon={Folder}
            title={titles.folder}
            subtitle="Choose iCloud Drive, Google Drive or OneDrive in Finder."
            click={() => setAdd('folder')}
          />
        </>
      )}
    </div>
  )
  return (
    <section className="hq-sources sync-accounts" aria-label="Accounts">
      <div className="sync-heading">
        <h2>Accounts</h2>
        {!!groups.size && (
          <button className="hq-ai-link" onClick={() => browse()}>
            Browse synced items
          </button>
        )}
      </div>
      <p className="muted">Keep email, calendars and Drive files up to date while Headquarters is open.</p>
      {issue && (
        <p role="alert" className="hq-ai-alert">
          {problem('storage')}
        </p>
      )}
      {!!groups.size && (
        <div className="panel data-rows">
          {Array.from(groups, ([id, rows]) => {
            const s = rows[0]
            const current =
              rows.find((r) => r.error === 'expired') ||
              rows.find((r) => r.error) ||
              rows.find((r) => r.id === active || r.cursor) ||
              s
            return (
              <Row
                key={id}
                icon={rows.length === 1 ? icons[s.kind] : Cloud}
                title={s.label}
                subtitle={[
                  rows.length === 1 ? names[s.kind] : brands[s.provider],
                  rows.map(count).join(', '),
                  status(current, active),
                ].join(' · ')}
                click={() => setManage(id)}
              />
            )
          })}
        </div>
      )}
      {(mac || providers.length > 0) &&
        (groups.size ? (
          <details className="sync-options">
            <summary>
              <Plus size={16} aria-hidden />
              Add account or folder
            </summary>
            {choices}
          </details>
        ) : (
          choices
        ))}
      {add && <Connect mode={add} close={() => setAdd(undefined)} />}
      {group && <Manage rows={group} close={() => setManage('')} />}
    </section>
  )
}

function Connect({ mode, close, existing }: { mode: Add; close: () => void; existing?: Connection[] }) {
  const { engine } = useSync()
  const { toast } = useHQ()
  const [lists, change] = useState<Partial<Record<'mail' | 'calendar', Choice[]>>>({})
  const [failures, setFailures] = useState<Record<string, string>>({})
  const [picks, pick] = useState<Partial<Record<SyncKind, Choice>>>({})
  const [selected, select] = useState<SyncKind[]>(existing?.map((x) => x.kind) ?? kinds)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const live = useRef(true)
  const grant = useRef<NewSource | undefined>(undefined)
  const controller = useRef(new AbortController())
  const lock = useRef(false)
  const oauth = mode === 'google' || mode === 'microsoft' ? mode : undefined
  const ready = oauth ? selected.length > 0 : Object.values(picks).some(Boolean)
  const choices = ['mail', 'calendar'] as const
  const discovery = !!(lists.mail || lists.calendar || Object.keys(failures).length)
  const discard = (s?: NewSource) => {
    if (s) void forget(s).catch(() => {})
  }
  useEffect(
    () => () => {
      live.current = false
      controller.current.abort()
      discard(grant.current)
    },
    [],
  )
  async function run(name: string, perform: () => Promise<void>) {
    if (lock.current) return
    lock.current = true
    setBusy(name)
    setError('')
    try {
      await perform()
    } catch (e) {
      if (live.current && errorCode(e) !== 'cancelled') setError(problem(errorCode(e), undefined, !oauth))
    } finally {
      lock.current = false
      if (live.current) setBusy('')
    }
  }
  function discover(only?: 'mail' | 'calendar') {
    void run('Looking for accounts…', async () => {
      for (const service of only ? [only] : choices) {
        if (!live.current) return
        let list: Choice[] = []
        let message = ''
        try {
          list = await accounts(service)
        } catch (e) {
          message = problem(errorCode(e), service, true)
        }
        if (!live.current) return
        change((old) => ({ ...old, [service]: list }))
        pick((old) => ({ ...old, [service]: list.find((v) => v.id === old[service]?.id) }))
        setFailures((old) => ({ ...old, [service]: message }))
      }
    })
  }
  async function folder() {
    const result = choice.parse(await nativeRequest({ action: 'driveFolder' }))
    const next = source('mac', result, 'drive')
    if (!live.current) {
      discard(next)
      return
    }
    discard(grant.current)
    grant.current = next
    pick({ drive: result })
  }
  function submit() {
    if (!engine || !ready) return
    void run(
      oauth ? 'Finish signing in through your browser, then return here.' : 'Starting sync…',
      async () => {
        const epoch = await engine.prepare()
        if (!live.current) return
        const rows = oauth
          ? await signIn(oauth, selected, controller.current.signal, existing?.[0].accountId)
          : kinds.flatMap((k) => (picks[k] ? [source('mac', picks[k]!, k)] : []))
        if (!live.current || !rows.length) return
        await engine.connect(rows, epoch)
        grant.current = undefined
        if (live.current) {
          toast('Sync started')
          close()
        }
      },
    )
  }
  const starting = busy === 'Starting sync…'
  return (
    <Dialog wide title={existing ? 'Sign in again' : titles[mode]} blocking={starting} onClose={close}>
      <div className="hq-ai-copy sync-copy">
        {mode === 'system' && (
          <>
            <p>
              Use an account already on this Mac, or add one in System Settings and turn on Mail and
              Calendars.
            </p>
            <p className="muted">
              macOS may ask for calendar access and permission to control Mail. Headquarters only reads data.
            </p>
            <div className="hq-ai-row-controls">
              <button
                disabled={!!busy}
                className="hq-ai-link"
                onClick={() =>
                  void run('Opening System Settings…', async () => {
                    await nativeRequest({ action: 'internetAccounts' })
                  })
                }
              >
                Open Internet Accounts
              </button>
              <button
                className={'btn' + (discovery ? '' : ' primary')}
                disabled={!!busy}
                onClick={() => discover()}
              >
                {discovery ? 'Refresh accounts' : 'Find accounts'}
              </button>
            </div>
            {choices.map((service) => {
              const list = lists[service]
              if (!list) return null
              return (
                <div key={service}>
                  {failures[service] ? (
                    <>
                      <p role="alert">{failures[service]}</p>
                      <button className="hq-ai-link" disabled={!!busy} onClick={() => discover(service)}>
                        Retry {names[service]}
                      </button>
                    </>
                  ) : list.length ? (
                    <label className="field">
                      {names[service]} account
                      <select
                        disabled={!!busy}
                        aria-label={names[service] + ' account'}
                        value={picks[service]?.id ?? ''}
                        onChange={(e) => {
                          const selected = list.find((r) => r.id === e.target.value)
                          pick((old) => ({ ...old, [service]: selected }))
                        }}
                      >
                        <option value="">Don’t sync {service === 'mail' ? 'mail' : 'calendars'}</option>
                        {list.map((c, i) => (
                          <option key={c.id} value={c.id}>
                            {c.label}
                            {list.filter((r) => r.label === c.label).length > 1 ? ' · ' + (i + 1) : ''}
                          </option>
                        ))}
                      </select>
                      <small>{scope(service, true)}</small>
                    </label>
                  ) : (
                    <p>{names[service]} · Add an account in Internet Accounts, then refresh this list.</p>
                  )}
                </div>
              )
            })}
          </>
        )}
        {mode === 'folder' && (
          <>
            <p>
              Choose a folder in Finder. If you use Google Drive or OneDrive, sign in to its Mac app first.
            </p>
            <button className="btn" disabled={!!busy} onClick={() => void run('Choosing folder…', folder)}>
              {picks.drive ? 'Change folder' : 'Choose folder…'}
            </button>
            {picks.drive && <b>{picks.drive.label}</b>}
            <p className="muted">{scope('drive', true)}</p>
          </>
        )}
        {oauth && (
          <>
            <p>
              {existing
                ? 'Reconnect ' + existing[0].label + ' to resume syncing.'
                : 'Choose what to sync from this account. You’ll sign in through your browser.'}
            </p>
            {kinds
              .filter((k) => !existing || selected.includes(k))
              .map((k) => (
                <label key={k} className="hq-check">
                  <input
                    type="checkbox"
                    checked={selected.includes(k)}
                    disabled={!!busy || !!existing}
                    onChange={(e) =>
                      select(e.target.checked ? [...selected, k] : selected.filter((v) => v !== k))
                    }
                  />
                  <span>
                    {serviceNames[oauth][k]}
                    <small>
                      {scope(k, false)}
                      {oauth === 'microsoft' && k === 'drive'
                        ? ' Microsoft grants permission to read files. Headquarters only requests metadata.'
                        : ''}
                    </small>
                  </span>
                </label>
              ))}
          </>
        )}
        <p className="muted">
          Read only. Synced items stay on this device and appear in your work plan, calendar and feed. They’re
          excluded from AI chat and backups.
        </p>
        {busy && <p role="status">{busy}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="actions">
          <button className="btn" disabled={starting} onClick={close}>
            {oauth && busy ? 'Cancel sign-in' : 'Cancel'}
          </button>
          <button className="btn primary" disabled={!ready || !!busy || !engine} onClick={submit}>
            {oauth ? 'Continue to ' + brands[oauth] : 'Start syncing'}
          </button>
        </div>
      </div>
    </Dialog>
  )
}
function Manage({ rows, close }: { rows: Connection[]; close: () => void }) {
  const { engine, browse, active } = useSync()
  const [confirm, ask] = useState(false)
  const [reconnect, login] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, fail] = useState(false)
  const s = rows[0]
  const running = rows.some((r) => r.id === active)
  const expired = rows.some((r) => r.error === 'expired')
  async function act(action: 'disconnect' | 'pause' | 'resume' | 'sync') {
    if (busy || !engine) return
    setBusy(true)
    fail(false)
    try {
      await engine.manage(rows, action)
      if (action === 'disconnect') close()
    } catch {
      fail(true)
    } finally {
      setBusy(false)
    }
  }
  if (reconnect && s.provider !== 'mac')
    return <Connect mode={s.provider} existing={rows} close={() => login(false)} />
  const error = failed && <p role="alert">Couldn’t update the connection. Check access and try again.</p>
  if (confirm)
    return (
      <Dialog title={'Disconnect ' + s.label + '?'} onClose={() => ask(false)} blocking={busy}>
        <div className="hq-ai-copy sync-copy">
          <p>{rows.map((r) => names[r.kind]).join(' · ')}</p>
          <p>
            This removes its synced items and suggestions from Headquarters. The originals and any copies you
            saved separately will stay in place.
          </p>
          {error}
          <div className="actions">
            <button className="btn" disabled={busy} onClick={() => ask(false)}>
              Cancel
            </button>
            <button className="btn danger" disabled={busy} onClick={() => void act('disconnect')}>
              Disconnect and remove
            </button>
          </div>
        </div>
      </Dialog>
    )
  return (
    <Dialog wide title="Manage connection" onClose={close}>
      <div className="hq-ai-copy sync-copy">
        <h3>
          {s.label} · {brands[s.provider]}
        </h3>
        {rows.map((row) => (
          <div key={row.id}>
            <b>
              {names[row.kind]} · {count(row)}
            </b>
            <p>{status(row, active)}</p>
            <p className="muted">{scope(row.kind, row.provider === 'mac')}</p>
            {row.error && <p role="alert">{problem(row.error, row.kind, row.provider === 'mac')}</p>}
            <button className="hq-ai-link" onClick={() => browse(row.id)}>
              Browse {rows.length > 1 ? names[row.kind] : 'items'}
            </button>
          </div>
        ))}
        <p className="muted">
          {s.paused
            ? 'Pausing stops updates. Saved items stay available on this device.'
            : 'Refreshes every 15 minutes while Headquarters is open. Large accounts can take longer.'}
        </p>
        {error}
        <div className="actions">
          <button className="sync-danger" disabled={busy} onClick={() => ask(true)}>
            Disconnect…
          </button>
          <button className="btn" disabled={busy} onClick={() => void act(s.paused ? 'resume' : 'pause')}>
            {s.paused ? 'Resume' : 'Pause'}
          </button>
          {expired ? (
            <button className="btn primary" onClick={() => login(true)}>
              Sign in again
            </button>
          ) : (
            !s.paused && (
              <button className="btn primary" disabled={busy || running} onClick={() => void act('sync')}>
                {rows.some((r) => r.error) ? 'Retry' : 'Sync now'}
              </button>
            )
          )}
        </div>
      </div>
    </Dialog>
  )
}
