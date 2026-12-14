import { AppUpdates } from './AppUpdates'
import { SourceConnections, SourceDialog } from './SourceDialog'
import { textSlice } from './textSlice'
import { useLinkedFiles } from './LinkedFiles'
import { searchKey } from './searchKey'
import { staleReview } from './persistence'
import { recordVersion, useRecordConflict } from './recordConflict'
import { useAssistant } from './assistant'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  BookOpen,
  ChevronRight,
  Download,
  FileUp,
  Files,
  Monitor,
  Moon,
  NotebookPen,
  RotateCcw,
  Search,
  Sun,
  Trash2,
  UploadCloud,
} from 'lucide-react'
import type { Data } from './types'
import { empty, sample } from './sample'
import { useHQ } from './store'
import { Dialog, PageTitle } from './ui'
import { uid } from './utils'
import { ExportButton, Unlock, inventory } from './BackupDialog'
import type { Encrypted } from './backup'
import { readFile, type FileImport } from './imports'
import { uniqueEvents } from './calendarImport'
import { alreadyInFeed, feedPostFromNote } from './feed/model'
import { isMacApp } from './desktop'
import { Install } from './Install'

const counted = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's')
export function DataConnections({ setup = false }: { setup?: boolean } = {}) {
  const { open, data, go } = useHQ()
  const links = useLinkedFiles()
  return (
    <section className="hq-data">
      {!setup && (
        <>
          <h2>Your data</h2>
          <p className="muted">
            {isMacApp() ? 'Stored on this Mac.' : 'Stored in this browser.'} Choose what to share in AI chat.
          </p>
        </>
      )}
      {setup && <SourceConnections setup />}
      <div className="panel data-rows">
        <button onClick={() => open({ kind: 'note' })}>
          <NotebookPen />
          <span>
            <b>Add note</b>
            <small>Write or paste something to keep.</small>
          </span>
          <ChevronRight />
        </button>
        <button onClick={() => open({ kind: 'import' })}>
          <FileUp />
          <span>
            <b>Import file</b>
            <small>Calendar, email, Markdown, text or CSV</small>
          </span>
          <ChevronRight />
        </button>
        {(!setup || links.available) && links.button}
        {!setup && (
          <>
            <button onClick={() => open({ kind: 'import', id: 'restore' })}>
              <RotateCcw />
              <span>
                <b>Restore backup</b>
                <small>Replace this workspace from a JSON file.</small>
              </span>
              <ChevronRight />
            </button>
            <button onClick={() => go('notes')}>
              <Files />
              <span>
                <b>Notes and files</b>
                <small>{data.notes.length} saved on this device</small>
              </span>
              <ChevronRight />
            </button>
          </>
        )}
      </div>
      {setup && (data.notes.length > 0 || data.events.length > 0) && (
        <p className="muted" role="status">
          {counted(data.notes.length, 'note')} · {counted(data.events.length, 'calendar event')}
        </p>
      )}
      {links.list}
    </section>
  )
}

function useReplacementReview() {
  const { data, replaceWorkspace, ensureCurrent } = useHQ()
  const [review, setReview] = useState<Data>()
  const [refreshed, setRefreshed] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const alive = useRef(true)
  useLayoutEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const stale = !!review && (invalid || review !== data)
  function start() {
    setInvalid(false)
    setRefreshed(false)
    setReview(data)
  }
  async function commit(next: Data, kind: 'reset' | 'restore') {
    if (!review || stale) return false
    try {
      await replaceWorkspace(next, review, kind, () => alive.current)
      return true
    } catch (reason) {
      if (reason instanceof Error && reason.message === staleReview) {
        setInvalid(true)
        return false
      }
      throw reason
    }
  }
  const notice = stale ? (
    <>
      <p role="alert" className="error">
        {staleReview}
      </p>
      <button
        type="button"
        className="btn"
        onClick={() => {
          if (!ensureCurrent()) return
          setReview(data)
          setRefreshed(true)
          setInvalid(false)
        }}
      >
        Review changes
      </button>
    </>
  ) : refreshed ? (
    <p>
      <b>Current workspace</b> · {inventory(data)}
    </p>
  ) : null
  return { start, commit, notice, stale }
}

export function ImportDialog() {
  const { modal } = useHQ()
  if (modal?.id === 'mac-calendar' || modal?.id === 'mac-mail')
    return <SourceDialog key={modal.id} mail={modal.id === 'mac-mail'} />
  return <FileImportDialog key={modal?.id} mode={modal?.id} />
}
function FileImportDialog({ mode }: { mode?: string }) {
  const { data, go, close, update, toast, guardedUpdate } = useHQ()
  const restore = mode === 'restore'
  const calendar = mode === 'ics'
  const email = mode === 'eml'
  const { resetChat } = useAssistant()
  const { setBriefDraft, clearPrompt } = useHQ()
  const review = useReplacementReview()
  const [selected, setSelected] = useState<FileImport>()
  const [locked, setLocked] = useState<Encrypted>()
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [pending, setPending] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    if (review.stale) setConfirm(false)
  }, [review.stale])
  const [drag, setDrag] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const contents = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (selected?.kind === 'backup') contents.current?.focus()
  }, [selected])
  const revision = useRef(0)
  async function read(file?: File) {
    if (!file || restoring) return
    review.start()
    const number = ++revision.current
    setError('')
    setSelected(undefined)
    setLocked(undefined)
    setName(file.name)
    setPending(true)
    setConfirm(false)
    try {
      if (calendar && !/\.ics$/i.test(file.name)) throw new Error('Choose an .ics calendar file.')
      if (email && !/\.eml$/i.test(file.name)) throw new Error('Choose an .eml email file.')
      const result = await readFile(file)
      if (number !== revision.current) return
      if (result.kind === 'encrypted') {
        setLocked(result)
        return
      }
      if (restore && result.kind !== 'backup') throw new Error('Choose a JSON workspace backup.')
      if (number === revision.current) setSelected(result)
    } catch (e) {
      if (number === revision.current) setError(e instanceof Error ? e.message : 'Could not read this file.')
    } finally {
      if (number === revision.current) setPending(false)
    }
  }
  const fileRevision = revision.current
  const isBackup = selected?.kind === 'backup'
  const newEvents = selected?.kind === 'calendar' ? uniqueEvents(data.events, selected.result.events) : []
  const mailNote = selected?.kind === 'note' && selected.note.id.startsWith('mail.')
  const duplicate =
    selected?.kind === 'note' &&
    data.notes.some((n) => n.id === selected.note.id || n.text === selected.note.text)
  const canSave =
    selected &&
    (isBackup ? confirm && !review.stale : selected.kind === 'calendar' ? newEvents.length > 0 : !duplicate)
  async function save() {
    if (!canSave || !selected || restoring || pending) return
    if (selected.kind === 'backup') {
      setRestoring(true)
      setError('')
      try {
        const next = { ...selected.data }
        delete next.setupStep
        delete next.setupReview
        if (!(await review.commit(next, 'restore'))) return
      } catch (e) {
        setError((e as Error).message)
        return
      } finally {
        setRestoring(false)
      }
      resetChat()
      setBriefDraft('')
      clearPrompt()
      toast('Backup restored')
      go('brief')
    } else if (selected.kind === 'calendar') {
      const events = newEvents.sort((a, b) => a.date.localeCompare(b.date))
      update(
        (d) => {
          d.events.push(...uniqueEvents(d.events, events))
        },
        'Imported ' + events.length + ' calendar events',
        'calendar',
      )
      if (data.setupStep) close()
      else go('calendar', 'schedule/' + events[0].date)
      toast('Calendar imported', () =>
        update(
          (d) => {
            const ids = new Set(events.map((e) => e.id))
            d.events = d.events.filter((e) => !ids.has(e.id))
          },
          'Undid calendar import',
          'calendar',
        ),
      )
    } else {
      if (mailNote) {
        setRestoring(true)
        setError('')
        const success = await guardedUpdate(
          (d) => {
            if (d.notes.some((n) => n.id === selected.note.id || n.text === selected.note.text)) return false
            d.notes.unshift(selected.note)
            return true
          },
          'Saved 1 note',
          'notes',
        )
        setRestoring(false)
        if (!success) {
          setError('Couldn’t save this copy. Check your workspace and available storage, then try again.')
          return
        }
      } else {
        update(
          (d) => {
            d.notes.unshift(selected.note)
          },
          'Imported ' + selected.note.title,
          'notes',
        )
      }
      if (data.setupStep) close()
      else go('notes')
      toast('File saved as a note')
    }
  }
  return (
    <Dialog
      title={
        restore ? 'Restore backup' : calendar ? 'Import calendar' : email ? 'Import email' : 'Import file'
      }
      onClose={() => {
        if (!restoring) close()
      }}
    >
      <input
        ref={input}
        hidden
        type="file"
        accept={
          restore ? '.json' : calendar ? '.ics' : email ? '.eml' : '.md,.markdown,.csv,.txt,.ics,.eml,.json'
        }
        onChange={(e) => {
          read(e.target.files?.[0])
          e.target.value = ''
        }}
      />
      <button
        className={'hq-drop' + (drag ? ' dragging' : '')}
        disabled={restoring}
        onDragOver={(e) => {
          e.preventDefault()
          setDrag(true)
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDrag(false)
          read(e.dataTransfer.files[0])
        }}
        onClick={() => input.current?.click()}
      >
        <UploadCloud size={27} />
        <b>{name || 'Choose a file or drop it here'}</b>
        <span>
          {name
            ? 'Choose another file'
            : restore
              ? 'Encrypted or plain Headquarters JSON'
              : calendar
                ? 'Calendar file (.ics) up to 4 MB'
                : email
                  ? 'Email file (.eml) up to 4 MB'
                  : 'ICS and EML up to 4 MB · Headquarters JSON · TXT, MD and CSV up to 100,000 characters'}
        </span>
      </button>
      <div className="hq-review" aria-live="polite">
        {pending && <p>Reading file…</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {locked && (
          <Unlock
            key={fileRevision}
            file={locked}
            onCancel={close}
            onUnlock={(unlocked) => {
              if (revision.current !== fileRevision) return
              setLocked(undefined)
              setSelected({ kind: 'backup', data: unlocked })
            }}
          />
        )}
        {!locked && !selected && !error && !pending && (
          <p>
            {restore
              ? 'You can review the backup before replacing anything.'
              : calendar
                ? 'Preview events before adding them to Calendar. Changes won’t sync.'
                : email
                  ? 'Save a message as a note. Attachments are left out.'
                  : 'Calendar imports are snapshots. Email, text and CSV files become searchable notes. Attachments are left out. Imported copies stay on this device.'}
          </p>
        )}
        {selected?.kind === 'calendar' && (
          <>
            <b>{counted(newEvents.length, 'new event')}</b>
            <p>
              {counted(selected.result.events.length - newEvents.length, 'duplicate')} ·{' '}
              {selected.result.skipped} skipped
            </p>
            {selected.result.recurring && (
              <p>
                Repeating events include the past two weeks and next 180 days. Repeats more frequent than
                daily are skipped.
              </p>
            )}
            {selected.result.truncated && <p>Only the first 500 events are included.</p>}
            <ul>
              {newEvents.map((item) => (
                <li key={item.id}>
                  {item.date} {item.time} · {item.title}
                </li>
              ))}
            </ul>
          </>
        )}
        {selected?.kind === 'note' && (
          <>
            <b>{selected.note.title}</b>
            <p>{duplicate ? 'This note is already in your workspace.' : 'Save as a note'}</p>
            <pre>{mailNote ? selected.note.text : textSlice(selected.note.text, 0, 2000)}</pre>
          </>
        )}
        {selected?.kind === 'backup' && (
          <>
            <h3 className="backup-contents" ref={contents} tabIndex={-1}>
              Backup contents
            </h3>
            <p>{inventory(selected.data)}</p>
            <p>
              This replaces all current workspace data, including chats and history, and disconnects synced accounts and local files.
              Provider accounts stay connected.
            </p>
            <ExportButton>Export current workspace</ExportButton>
            {review.notice}
            <label className="hq-check">
              <input
                type="checkbox"
                disabled={review.stale || restoring}
                checked={confirm && !review.stale}
                onChange={(e) => setConfirm(e.target.checked)}
              />
              Replace the current workspace
            </label>
          </>
        )}
      </div>
      {!locked && (
        <div className="actions">
          <button className="btn" disabled={restoring} onClick={close}>
            Cancel
          </button>
          <button
            className={'btn ' + (isBackup ? 'danger' : 'primary')}
            disabled={!canSave || pending || restoring}
            onClick={save}
          >
            {restoring
              ? mailNote
                ? 'Saving…'
                : 'Restoring…'
              : isBackup
                ? 'Restore backup'
                : selected?.kind === 'note'
                  ? 'Save note'
                  : 'Import'}
          </button>
        </div>
      )}
    </Dialog>
  )
}

export function NoteEditor() {
  const { data, modal, close, update, toast } = useHQ()
  const old = data.notes.find((n) => n.id === modal?.id)
  const conflict = useRecordConflict(old, close, 'duplicate')
  const [title, setTitle] = useState(old?.title ?? '')
  const [text, setText] = useState(old?.text ?? '')
  const [remove, setRemove] = useState(false)
  function save() {
    const copy = conflict.stale
    if (!title.trim() || !text.trim() || !conflict.check(copy)) return
    const note = {
      ...(copy ? {} : old),
      id: copy ? uid() : (old?.id ?? uid()),
      title: title.trim(),
      text: text.trim(),
      updated: new Date().toISOString(),
    }
    update(
      (d) => {
        d.notes = [note, ...d.notes.filter((x) => x.id !== note.id)]
      },
      (old && !copy ? 'Edited ' : 'Added ') + note.title,
      'notes',
    )
    close()
    toast(copy ? 'Saved as a new item.' : 'Note saved')
  }
  function erase() {
    if (!old || !conflict.check()) return
    update(
      (d) => {
        d.notes = d.notes.filter((n) => n.id !== old.id)
      },
      'Deleted a note',
      'notes',
    )
    close()
    toast('Note deleted', () =>
      update(
        (d) => {
          d.notes.unshift(old)
        },
        'Restored a note',
        'notes',
      ),
    )
  }
  return (
    <Dialog
      title={remove && !conflict.stale ? 'Delete note?' : modal?.id ? 'Edit note' : 'Add note'}
      onClose={conflict.dismiss}
    >
      {remove && !conflict.stale ? (
        <>
          <p>This removes “{old?.title}” from this device. Copies in chats and the feed will remain.</p>
          <div className="actions">
            <button className="btn" onClick={() => setRemove(false)}>
              Cancel
            </button>
            <button className="btn danger" onClick={erase}>
              Delete note
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <div className="form-grid">
            <label className="field full">
              Title
              <input required maxLength={240} value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="field full">
              Note
              <textarea
                required
                rows={9}
                maxLength={100000}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          </div>
          {conflict.notice}
          <div className="actions">
            {old && !conflict.stale && (
              <button
                type="button"
                className="icon-btn remove-note"
                aria-label="Delete note"
                onClick={() => setRemove(true)}
              >
                <Trash2 size={18} />
              </button>
            )}
            {!conflict.stale && (
              <button type="button" className="btn" onClick={conflict.dismiss}>
                Cancel
              </button>
            )}
            <button className="btn primary" disabled={!title.trim() || !text.trim()}>
              {conflict.stale ? 'Save as new' : 'Save note'}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
export function Notes() {
  const { open, data, update, toast, go } = useHQ()
  const [query, setQuery] = useState('')
  const needle = searchKey(query.trim())
  const copied = alreadyInFeed(data.posts)
  const items = needle
    ? data.notes.filter((n) => searchKey(n.title + ' ' + n.text).includes(needle))
    : data.notes
  return (
    <>
      <PageTitle title="Notes and files" subtitle="Search your notes or choose one to edit.">
        <button className="btn" onClick={() => open({ kind: 'import' })}>
          Import file
        </button>
        <button className="btn primary" onClick={() => open({ kind: 'note' })}>
          Add note
        </button>
      </PageTitle>
      <div className="hq-notes">
        <label className="hq-search">
          <Search size={18} />
          <input
            type="search"
            placeholder="Search notes"
            aria-label="Search notes"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="panel">
          {!items.length && (
            <div className="empty">
              {query ? 'No notes match your search.' : 'Add a note or import a text file to get started.'}
            </div>
          )}
          {items.map((n) => (
            <div className="hq-note" key={n.id}>
              <button onClick={() => open({ kind: 'note', id: n.id })}>
                <b>{n.title}</b>
                <span className="muted">{textSlice(n.text, 0, 200)}</span>
                <small>
                  {n.source || 'Note'} · {new Date(n.updated).toLocaleDateString()}
                </small>
              </button>
              <button
                className="btn"
                onClick={() => {
                  if (copied(n)) {
                    go('feed')
                    return
                  }
                  update(
                    (d) => {
                      d.posts.unshift(feedPostFromNote(n))
                    },
                    'Added a note to your feed',
                    'feed',
                  )
                  toast('Copied to your personal feed')
                }}
              >
                <BookOpen size={16} />
                {copied(n) ? 'View feed' : 'Add to feed'}
              </button>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

export function Settings() {
  const { data, update, toast, go, open } = useHQ()
  const [editing, setEditing] = useState<{ value: string; initial: string }>()
  const name = editing?.value ?? data.profile.name
  const loadName = () => setEditing(undefined)
  const conflict = useRecordConflict(
    data.profile.name,
    loadName,
    undefined,
    loadName,
    recordVersion(editing?.initial ?? data.profile.name),
  )
  const [replace, setReplace] = useState<'blank' | 'sample' | null>(null)
  const { resetChat } = useAssistant()
  const { setBriefDraft, clearPrompt } = useHQ()
  const review = useReplacementReview()
  const [clearing, setClearing] = useState(false)
  const [resetError, setResetError] = useState('')
  function beginReset(mode: 'blank' | 'sample') {
    review.start()
    setResetError('')
    setReplace(mode)
  }
  async function reset() {
    if (clearing || review.stale) return
    setClearing(true)
    setResetError('')
    const next = replace === 'blank' ? empty() : sample()
    try {
      if (!(await review.commit({ ...next, theme: data.theme }, 'reset'))) return
    } catch (e) {
      setResetError((e as Error).message)
      return
    } finally {
      setClearing(false)
    }
    resetChat()
    setBriefDraft('')
    clearPrompt()
    setReplace(null)
    go('brief')
    toast(next.sample ? 'Sample workspace loaded' : 'Your new workspace is ready')
  }
  return (
    <>
      <PageTitle title="Settings" />
      <div className="settings-groups">
        <section className="panel">
          <h2>Personal</h2>
          <form
            data-draft={editing ? 'name' : undefined}
            onSubmit={(e) => {
              e.preventDefault()
              if (!conflict.check()) return
              update(
                (d) => {
                  d.profile.name = name.trim()
                },
                'Updated display name',
                'settings',
              )
              loadName()
              toast('Name saved')
            }}
          >
            <label className="field">
              Display name
              <input
                value={name}
                maxLength={240}
                onChange={(e) =>
                  setEditing(
                    e.target.value === data.profile.name
                      ? undefined
                      : { value: e.target.value, initial: editing?.initial ?? data.profile.name },
                  )
                }
              />
            </label>
            {conflict.notice}
            {!conflict.stale && (
              <button className="btn" disabled={name.trim() === data.profile.name}>
                Save
              </button>
            )}
          </form>
          <p className="muted">
            {data.sample
              ? 'This workspace includes fictional sample data.'
              : isMacApp()
                ? 'Your workspace stays on this Mac.'
                : 'Your workspace lives in this browser.'}
          </p>
          <button
            className="btn"
            disabled={!!editing}
            onClick={() => {
              update((d) => {
                d.setupStep = 'profile'
                d.setupReview = true
              })
            }}
          >
            Review setup
          </button>
          {data.sample && (
            <button className="btn primary" onClick={() => beginReset('blank')}>
              Start fresh
            </button>
          )}
        </section>
        <section className="panel">
          <h2>Appearance</h2>
          <div className="appearance" role="group" aria-label="Appearance">
            {(
              [
                ['system', 'System', Monitor],
                ['light', 'Light', Sun],
                ['dark', 'Dark', Moon],
              ] as const
            ).map(([value, label, Icon]) => (
              <button
                key={value}
                aria-pressed={data.theme === value}
                onClick={() =>
                  update((d) => {
                    d.theme = value
                  })
                }
              >
                <Icon size={17} />
                {label}
              </button>
            ))}
          </div>
        </section>
        {isMacApp() ? <AppUpdates editing={!!editing} /> : <Install />}
        <section className="panel">
          <h2>Data and backup</h2>
          <p>{inventory(data)}</p>
          <p className="muted">
            Choose an encrypted or plain JSON backup. Encryption protects the file only.{' '}
            {isMacApp() ? 'This Mac' : 'This browser'} stores your workspace and chat history in plain text.
          </p>
          <div className="page-tools">
            <ExportButton>
              <Download size={16} />
              Export backup
            </ExportButton>
            <button className="btn" onClick={() => open({ kind: 'import', id: 'restore' })}>
              Restore backup
            </button>
            <button className="btn" onClick={() => go('connections')}>
              Connections
            </button>
          </div>
        </section>
        <section className="panel">
          <h2>Reset workspace</h2>
          <p className="muted">
            Replacing this workspace removes all local records and chats. Disconnect AI providers separately
            in Connections.
          </p>
          <div className="page-tools">
            <button className="btn danger" onClick={() => beginReset('blank')}>
              Clear workspace
            </button>
            <button className="btn" onClick={() => beginReset('sample')}>
              Load sample
            </button>
          </div>
        </section>
      </div>
      {replace && (
        <Dialog
          title={replace === 'blank' ? 'Start with a blank workspace?' : 'Replace workspace with sample?'}
          onClose={() => {
            if (!clearing) setReplace(null)
          }}
        >
          <p>
            All current data, including your edits, will be removed. Linked files and synced accounts will be disconnected. The
            originals stay on your device. Export a backup first if you want to keep it.
          </p>
          {review.notice}
          {resetError && (
            <p role="alert" className="error">
              {resetError}
            </p>
          )}
          <div className="actions">
            <ExportButton>Export backup</ExportButton>
            <button className="btn" disabled={clearing} onClick={() => setReplace(null)}>
              Cancel
            </button>
            <button className="btn danger" disabled={clearing || review.stale} onClick={reset}>
              {replace === 'blank' ? 'Clear workspace' : 'Replace workspace'}
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}
