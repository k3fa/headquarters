import { Accounts } from './sync/Accounts'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, ChevronRight, Mail } from 'lucide-react'
import { useHQ } from './store'
import { dayLabel } from './plan/shared'
import { endFields } from './plan/logic'
import { displayTime } from './utils'
import { Dialog } from './ui'
import type { HQEvent } from './types'
import {
  applySelection,
  calendars,
  calendarPreview,
  importRoute,
  itemID,
  mailPreview,
  nativeImportAvailable,
  newItems,
  type Calendars,
  type Preview,
  type PreviewItem,
} from './importSources'
import './sourceDialog.css'

export function SourceConnections({ setup = false }: { setup?: boolean }) {
  const { open } = useHQ()
  const native = nativeImportAvailable()
  return (
    <>
      <Accounts />
      <section className="hq-sources" aria-label="Calendar and email">
        {!setup && (
          <>
            <h2>Calendar and email</h2>
            <p className="muted">
              {native
                ? 'One-time imports. These copies won’t update automatically.'
                : 'Preview files before saving copies in this browser.'}
            </p>
          </>
        )}
        {setup && native && (
          <p className="muted">One-time imports. These copies won’t update automatically.</p>
        )}
        <div className="panel data-rows">
          <button onClick={() => open({ kind: 'import', id: importRoute('calendar') })}>
            <CalendarDays aria-hidden />
            <span>
              <b>{native ? 'Connect Apple Calendar' : 'Import calendar'}</b>
              <small>
                {native
                  ? 'Choose a calendar and review the next 30 days.'
                  : 'Choose an .ics file to preview events.'}
              </small>
            </span>
            <ChevronRight aria-hidden />
          </button>
          <button onClick={() => open({ kind: 'import', id: importRoute('mail') })}>
            <Mail aria-hidden />
            <span>
              <b>{native ? 'Connect Apple Mail' : 'Import email'}</b>
              <small>
                {native
                  ? 'Save messages you select in Mail as notes.'
                  : 'Choose an .eml file to save as a note.'}
              </small>
            </span>
            <ChevronRight aria-hidden />
          </button>
        </div>
      </section>
    </>
  )
}

function eventDetail(event: HQEvent) {
  const { endDate, endTime } = endFields(event.date, event.time, event.duration, !!event.allDay)
  const to = endDate === event.date ? '' : dayLabel(endDate)
  const times = event.allDay
    ? 'All day'
    : [displayTime(event.time), [to, displayTime(endTime)].filter(Boolean).join(' ')].join(' – ')
  const range = event.allDay && to ? dayLabel(event.date) + ' – ' + to : dayLabel(event.date)
  return [range, times, event.location].filter(Boolean).join(' · ')
}
function Choice({
  item,
  checked,
  toggle,
  disabled,
}: {
  item: PreviewItem
  checked: boolean
  toggle: () => void
  disabled: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const title = item.kind === 'mail' ? item.note.title : item.event.title
  const detail =
    item.kind === 'mail' ? [item.sender, item.received].filter(Boolean).join(' · ') : eventDetail(item.event)
  return (
    <li>
      <label className="hq-check">
        <input type="checkbox" checked={checked} disabled={disabled} onChange={toggle} />
        <span>
          <b>{title}</b>
          <span>{detail}</span>
          {item.kind === 'mail' && item.shortened && <span>Shortened for import</span>}
        </span>
      </label>
      {item.kind === 'mail' && item.excerpt && (
        <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
          <summary className="hq-ai-link">{expanded ? 'Hide excerpt' : 'Show excerpt'}</summary>
          <pre>{item.excerpt}</pre>
        </details>
      )}
    </li>
  )
}

const plural = (n: number, word: string) => n + ' ' + word + (n === 1 ? '' : 's')
function issue(e: unknown, mail: boolean) {
  const code = e instanceof Error ? e.message : e
  if (code === 'denied')
    return mail
      ? 'Mail access is off. In System Settings → Privacy & Security → Automation, turn on Mail under Headquarters.'
      : 'Calendar access is off. In System Settings → Privacy & Security → Calendars, allow Headquarters full access.'
  return 'Couldn’t read ' + (mail ? 'Mail' : 'Calendar') + '. Try again or use a file.'
}

export function SourceDialog({ mail }: { mail: boolean }) {
  const { open, close, data, guardedUpdate, toast, go } = useHQ()
  const [sources, setSources] = useState<Calendars>()
  const [calendar, setCalendar] = useState('')
  const [preview, setPreview] = useState<Preview>()
  const [selected, choose] = useState(new Set<string>())
  const [pending, setPending] = useState('')
  const [problem, fail] = useState('')
  const [saving, setSaving] = useState(false)
  const picker = useRef<HTMLSelectElement>(null)
  const summary = useRef<HTMLParagraphElement>(null)
  const all = useRef<HTMLInputElement>(null)
  const revision = useRef(0)
  const items = useMemo(() => (preview ? newItems(data, preview.items) : []), [data, preview])
  const picked = items.filter((i) => selected.has(itemID(i)))
  const n = picked.length
  const duplicates = (preview?.items.length ?? 0) - items.length
  const title = mail ? 'Connect Apple Mail' : 'Connect Apple Calendar'
  const start = mail ? 'Preview selected messages' : 'Show calendars'
  const refresh = mail ? 'Read selection again' : 'Refresh preview'
  const action = (mail ? 'Save ' : 'Import ') + plural(n, mail ? 'note' : 'event')
  const error = useRef<HTMLParagraphElement>(null)

  useLayoutEffect(
    () => () => {
      revision.current++
    },
    [],
  )
  useLayoutEffect(() => {
    if (sources) picker.current?.focus()
  }, [sources])
  useLayoutEffect(() => {
    if (preview) summary.current?.focus()
  }, [preview])
  useLayoutEffect(() => {
    if (problem) error.current?.focus()
  }, [problem])
  useLayoutEffect(() => {
    if (all.current) all.current.indeterminate = n > 0 && n < items.length
  }, [n, items.length])

  async function read(id = '') {
    if (saving || pending) return
    const attempt = ++revision.current
    setPreview(undefined)
    choose(new Set())
    fail('')
    setCalendar(id)
    setPending(mail ? 'Reading selected messages…' : id ? 'Reading events…' : 'Looking for calendars…')
    try {
      if (!mail && !id) {
        setSources(undefined)
        const result = await calendars()
        if (attempt !== revision.current) return
        if (!result.calendars.length) {
          fail('No calendars found. Add an account in Calendar, then try again.')
          return
        }
        setSources(result)
      } else {
        const result = await (mail ? mailPreview() : calendarPreview(id))
        if (attempt === revision.current) setPreview(result)
      }
    } catch (e) {
      if (attempt !== revision.current) return
      fail(issue(e, mail))
      if (!mail) {
        setSources(undefined)
        setCalendar('')
      }
    } finally {
      if (attempt === revision.current) setPending('')
    }
  }
  function dismiss() {
    if (!saving) {
      revision.current++
      close()
    }
  }
  async function save() {
    if (saving || !n || pending) return
    setSaving(true)
    fail('')
    const attempt = ++revision.current
    const status = (mail ? 'Saved ' : 'Imported ') + plural(n, mail ? 'note' : 'event')
    const saved = await guardedUpdate(
      (draft) => attempt === revision.current && applySelection(draft, picked),
      status,
      mail ? 'notes' : 'calendar',
    )
    if (attempt !== revision.current) return
    setSaving(false)
    if (!saved) {
      fail('Couldn’t save these copies. Check your workspace and available storage, then try again.')
      return
    }
    if (data.setupStep) close()
    else if (picked[0].kind === 'calendar') go('calendar', 'schedule/' + picked[0].event.date)
    else go('notes')
    toast(status)
  }

  return (
    <Dialog title={title} wide onClose={dismiss}>
      <div className="hq-ai-copy hq-source-dialog">
        {!sources &&
          !preview &&
          !pending &&
          (mail ? (
            <>
              <p>In Apple Mail, select up to 25 messages, then come back here.</p>
              <p className="muted">
                If your account is missing, choose Mail → Add Account on your Mac to add Gmail, Outlook or
                another account.
              </p>
              <p className="muted">
                macOS may ask to let Headquarters control Mail. Headquarters reads each selected message’s
                subject, sender, date and up to 20,000 characters of text. It won’t send or change mail.
              </p>
            </>
          ) : (
            <>
              <p>
                Choose one calendar to preview up to 200 events in the next 30 days. Headquarters reads
                titles, dates, times and locations.
              </p>
              <p className="muted">
                If your account is missing, choose Calendar → Add Account on your Mac to add Google, Outlook
                or another account.
              </p>
              <p className="muted">
                macOS may ask for full calendar access. Headquarters only reads events when you ask.
              </p>
            </>
          ))}
        {sources && (
          <>
            <label className="field">
              Calendar
              <select
                ref={picker}
                value={calendar}
                disabled={!!pending || saving}
                onChange={(e) => read(e.target.value)}
              >
                <option value="" disabled>
                  Choose a calendar
                </option>
                {sources.calendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {[c.title, c.source].filter(Boolean).join(' · ')}
                  </option>
                ))}
              </select>
            </label>
            {sources.truncated && <p>Showing the first 200 calendars.</p>}
          </>
        )}
        {pending && <p role="status">{pending}</p>}
        {preview && (
          <div className="hq-review">
            <p role="status" ref={summary} tabIndex={-1}>
              {items.length} new · {duplicates} already imported
            </p>
            {preview.truncated && (
              <p>
                {mail
                  ? 'Showing the first 25 messages. Select a smaller group in Mail and read the selection again to review the rest.'
                  : 'Showing the first 200 events.'}
              </p>
            )}
            {preview.skipped > 0 && <p>{preview.skipped} skipped</p>}
            {duplicates > 0 && (
              <p>
                {items.length
                  ? 'Existing copies, including your edits, stay as they are.'
                  : 'Already imported. Your saved copies are unchanged.'}
              </p>
            )}
            {!preview.items.length && (
              <p>
                {mail
                  ? 'No messages selected. Select messages in Apple Mail, then try again.'
                  : preview.skipped
                    ? 'No events could be imported. Try another calendar or use a file.'
                    : 'No events in the next 30 days. Choose another calendar or refresh the preview.'}
              </p>
            )}
            {!!items.length && (
              <>
                <div className="hq-select-all">
                  <label className="hq-check">
                    <input
                      ref={all}
                      type="checkbox"
                      checked={n === items.length}
                      disabled={saving}
                      onChange={(e) => choose(new Set(e.target.checked ? items.map(itemID) : []))}
                    />{' '}
                    Select all
                  </label>
                  <span role="status">{n} selected</span>
                </div>
                <ul>
                  {items.map((item) => {
                    const id = itemID(item)
                    return (
                      <Choice
                        item={item}
                        key={id}
                        checked={selected.has(id)}
                        disabled={saving}
                        toggle={() =>
                          choose((old) => {
                            const next = new Set(old)
                            if (next.has(id)) next.delete(id)
                            else next.add(id)
                            return next
                          })
                        }
                      />
                    )
                  })}
                </ul>
                <p>Only the copies you choose are saved here. Changes won’t sync.</p>
                {!n && <p>Choose at least one {mail ? 'message' : 'event'}.</p>}
              </>
            )}
          </div>
        )}
        {problem && (
          <p role="alert" ref={error} tabIndex={-1}>
            {problem}
          </p>
        )}
        <div className="hq-source-links">
          {preview && (
            <button className="hq-ai-link" disabled={saving} onClick={() => read(calendar)}>
              {refresh}
            </button>
          )}
          <button
            className="hq-ai-link"
            disabled={saving}
            onClick={() => {
              revision.current++
              open({ kind: 'import', id: mail ? 'eml' : 'ics' })
            }}
          >
            Use an {mail ? '.eml' : '.ics'} file
          </button>
        </div>
        <div className="actions">
          <button className="btn" disabled={saving} onClick={dismiss}>
            {preview && !items.length ? 'Close' : 'Cancel'}
          </button>
          {!preview && !pending && !sources && (
            <button className="btn primary" onClick={() => read()}>
              {problem ? 'Retry' : start}
            </button>
          )}
          {!!items.length && (
            <button className="btn primary" disabled={!n || saving} onClick={save}>
              {saving ? 'Saving…' : action}
            </button>
          )}
        </div>
      </div>
    </Dialog>
  )
}
