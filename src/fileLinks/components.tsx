import { textSlice } from '../textSlice'
import { useEffect, useRef, useState } from 'react'
import { Ellipsis, FileSymlink, Link2Off } from 'lucide-react'
import { Dialog } from '../ui'
import type { FilePlan, LinkedImport, UnlinkPlan } from './model'
import type { LinkedFile } from './storage'

export type Prepared = { source: LinkedImport; next: LinkedFile; plan: FilePlan }
export type FileAction =
  | { mode: 'link'; preview?: Prepared }
  | { mode: 'refresh'; file: LinkedFile; preview: Prepared }
  | { mode: 'unlink'; file: LinkedFile; plan: UnlinkPlan }

export type RowStatus = { kind: 'error' | 'grant' | 'success'; message: string }

const count = (n: number, label: string) => n + ' ' + label + (n === 1 ? '' : 's')

export function LinkedRow({
  file,
  status,
  pending,
  refresh,
  unlink,
}: {
  file: LinkedFile
  status?: RowStatus
  pending: string
  refresh: (grant: boolean) => void
  unlink: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const checked = new Date(file.checked)
  const action = status?.kind === 'grant' ? 'Allow access' : status?.kind === 'error' ? 'Retry' : 'Refresh'
  useEffect(() => {
    if (!expanded) return
    const close = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setExpanded(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [expanded])

  return (
    <li className="linked-file">
      <div className="linked-file-summary">
        <FileSymlink size={19} aria-hidden="true" />
        <div>
          <b>{file.name}</b>
          <small>
            {file.kind === 'calendar' ? 'Calendar' : 'Note'} · Last checked{' '}
            <time dateTime={file.checked}>
              {checked.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
            </time>
          </small>
        </div>
      </div>
      <div className="linked-controls">
        <button className="btn" disabled={!!pending} onClick={() => refresh(status?.kind === 'grant')}>
          {pending === file.id ? 'Checking…' : action}
        </button>
        <div
          className="linked-more"
          ref={menu}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setExpanded(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && expanded) {
              setExpanded(false)
              button.current?.focus()
            }
          }}
        >
          <button
            className="icon-btn"
            aria-label={'More actions for ' + file.name}
            aria-expanded={expanded}
            disabled={!!pending}
            onClick={() => setExpanded(!expanded)}
            ref={button}
          >
            <Ellipsis size={19} />
          </button>
          {expanded && (
            <div className="panel">
              <button
                onClick={() => {
                  setExpanded(false)
                  button.current?.focus()
                  unlink()
                }}
              >
                <Link2Off size={16} />
                Unlink
              </button>
            </div>
          )}
        </div>
      </div>
      {status && (
        <p
          role={status.kind === 'error' ? 'alert' : 'status'}
          className={status.kind === 'error' ? 'error' : 'muted'}
        >
          {status.message}
        </p>
      )}
    </li>
  )
}

function Preview({ preview }: { preview: Prepared }) {
  const { source, plan } = preview
  return (
    <>
      <b>
        {plan.added} new · {plan.changed} changed
      </b>
      <p>
        {count(plan.duplicates, 'duplicate')} · {source.kind === 'calendar' ? source.result.skipped : 0}{' '}
        skipped
      </p>
      {plan.edited + plan.deleted > 0 && (
        <p>
          Local changes protected. {count(plan.edited, 'edited record')} kept,{' '}
          {count(plan.deleted, 'deleted record')} left out.
        </p>
      )}
      {plan.absent > 0 && (
        <p>
          {count(plan.absent, 'record')} missing from this file. Any existing copies will remain in your
          workspace.
        </p>
      )}
      {source.kind === 'calendar' ? (
        <>
          {source.result.recurring && (
            <p>
              Repeating events cover the past two weeks and next 180 days. Repeats more frequent than daily
              are skipped.
            </p>
          )}
          {source.result.truncated && <p>Only the first 500 events are included.</p>}
          {source.result.events.some((event) => !event.uid) && (
            <p>Events without an ID may appear as new when renamed or moved.</p>
          )}
          {plan.writes.length > 0 && (
            <ul>
              {plan.writes.map(
                (item) =>
                  'date' in item && (
                    <li key={item.id}>
                      {item.date} {item.time} · {item.title}
                    </li>
                  ),
              )}
            </ul>
          )}
        </>
      ) : (
        <>
          <b>{source.note.title}</b>
          <p>{plan.duplicates ? 'This note is already in your workspace.' : 'Text file preview'}</p>
          <pre>{textSlice(source.note.text, 0, 2000)}</pre>
        </>
      )}
      {!plan.writes.length && <p>No changes to apply.</p>}
    </>
  )
}

export function FileDialog({
  action,
  pending,
  error,
  close,
  choose,
  confirm,
}: {
  action: FileAction
  pending: string
  error: string
  close: () => void
  choose: () => void
  confirm: (remove: boolean) => void
}) {
  const [remove, setRemove] = useState(false)
  const saving = pending === 'save'
  if (action.mode === 'unlink') {
    const n = action.plan.removable.length
    return (
      <Dialog title="Unlink file?" onClose={close}>
        <div className="hq-review linked-review">
          <b>{action.file.name}</b>
          <p>This forgets the link on this device. The source file stays unchanged.</p>
          {action.plan.edited > 0 && (
            <p>{count(action.plan.edited, 'locally edited record')} will stay in your workspace.</p>
          )}
          {n > 0 && (
            <label className="hq-check">
              <input type="checkbox" checked={remove} onChange={(event) => setRemove(event.target.checked)} />
              Also remove {count(n, 'imported record')}
            </label>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="actions">
          <button className="btn" disabled={saving} onClick={close}>
            Cancel
          </button>
          <button
            className={remove ? 'btn danger' : 'btn primary'}
            disabled={saving}
            onClick={() => confirm(remove)}
          >
            {saving ? 'Unlinking…' : remove ? 'Remove and unlink' : 'Keep copies and unlink'}
          </button>
        </div>
      </Dialog>
    )
  }

  const linking = action.mode === 'link'
  const { preview } = action
  const canApply = linking || !!preview?.plan.writes.length
  return (
    <Dialog title={linking ? 'Link a file' : 'Refresh file'} onClose={close}>
      {linking && (
        <>
          <button className="hq-drop linked-review" disabled={!!pending} onClick={choose}>
            <FileSymlink size={26} aria-hidden="true" />
            <b>{preview ? preview.next.name : 'Choose file'}</b>
            <span>
              {preview ? 'Choose another file' : 'ICS up to 4 MB · TXT, MD and CSV up to 100,000 characters'}
            </span>
          </button>
          <p className="muted linked-description">
            Read only. Headquarters checks this file when you choose Refresh.
          </p>
        </>
      )}
      <div className="hq-review linked-review" aria-live="polite">
        {pending === 'choose' && <p>Reading file…</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {preview && (
          <>
            {!linking && <b>{preview.next.name}</b>}
            <Preview preview={preview} />
          </>
        )}
        {linking && <p>Backups include local copies. File access stays in this browser.</p>}
      </div>
      <div className="actions">
        <button className="btn" disabled={saving} onClick={close}>
          {canApply ? 'Cancel' : 'Close'}
        </button>
        {canApply && (
          <button className="btn primary" disabled={!preview || !!pending} onClick={() => confirm(false)}>
            {saving ? 'Saving…' : linking ? 'Link file' : 'Apply'}
          </button>
        )}
      </div>
    </Dialog>
  )
}
