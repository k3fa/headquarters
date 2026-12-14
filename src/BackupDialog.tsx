import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { LockKeyhole } from 'lucide-react'
import { Dialog } from './ui'
import { download } from './utils'
import { useHQ } from './store'
import {
  phraseError,
  protectWorkspace,
  supportsEncryption,
  unavailable,
  unlockWorkspace,
  unlockError,
  type Encrypted,
} from './backup'
import type { Data } from './types'
import { serializeWorkspace } from './validation'
import './backup.css'

const counted = (n: number, label: string) =>
  n + ' ' + (n === 1 ? label : label.endsWith(' entry') ? label.slice(0, -1) + 'ies' : label + 's')
export function inventory(data: Data) {
  const milestones = (items: { milestones: unknown[] }[]) =>
    items.reduce((total, item) => total + item.milestones.length, 0)
  const optional: [number, string][] = [
    [data.posts.length, 'Feed post'],
    [data.posts.reduce((sum, item) => sum + item.comments.length, 0), 'Feed comment'],
    [data.career.length, 'career entry'],
    [data.goals.length, 'goal'],
    [milestones(data.projects) + milestones(data.goals), 'milestone'],
    [data.entries.length, 'notebook entry'],
    [data.history.length, 'history entry'],
  ]
  return [
    counted(data.tasks.length, 'task'),
    counted(data.events.length, 'event'),
    counted(data.projects.length, 'project'),
    counted(data.notes.length, 'note'),
    counted(data.chats.length, 'chat'),
    ...optional.filter(([n]) => n > 0).map(([n, label]) => counted(n, label)),
  ].join(' · ')
}

export function ExportButton({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState(false)
  return (
    <>
      <button type="button" className="btn" onClick={() => setShown(true)}>
        {children}
      </button>
      {shown && <ExportDialog onClose={() => setShown(false)} />}
    </>
  )
}

function ExportDialog({ onClose }: { onClose: () => void }) {
  const { data, today, toast } = useHQ()
  const [encrypted, setEncrypted] = useState(true)
  const [phrase, setPhrase] = useState('')
  const [confirm, setConfirm] = useState('')
  const [reveal, setReveal] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const available = supportsEncryption()
  const active = useRef(true)
  const id = useId()
  const first = useRef<HTMLInputElement>(null)
  const second = useRef<HTMLInputElement>(null)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const mismatch = phrase === confirm ? '' : 'The passphrases don’t match.'
  const invalid = phraseError(phrase)
  const close = () => {
    active.current = false
    onClose()
  }
  async function save() {
    if (pending || (encrypted && !available)) return
    if (encrypted && (invalid || mismatch)) {
      setSubmitted(true)
      ;(invalid ? first : second).current?.focus()
      return
    }
    setPending(true)
    setReveal(false)
    setError('')
    try {
      const raw = encrypted ? await protectWorkspace(data, phrase) : serializeWorkspace(data)
      if (!active.current) return
      download('Headquarters-' + today + (encrypted ? '.encrypted' : '') + '.json', raw, 'application/json')
      toast('Backup download started')
      close()
    } catch {
      setError('Couldn’t export the backup. Try again.')
      setPending(false)
    }
  }
  function changeMode(protectedMode: boolean) {
    setEncrypted(protectedMode)
    setReveal(false)
    setSubmitted(false)
    setPhrase('')
    setConfirm('')
    setError('')
  }
  return (
    <Dialog title="Export backup" onClose={close}>
      <form
        className="backup-options"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
        autoComplete="off"
      >
        <div>
          <p>{inventory(data)}</p>
          <p className="muted">
            Includes chats and history. Excludes provider credentials and file permissions. Encryption
            protects only this copy.
          </p>
        </div>
        {encrypted && !available && (
          <p role="alert" className="error">
            {unavailable}
          </p>
        )}
        <fieldset disabled={pending}>
          <legend>Protection</legend>
          <label>
            <input type="radio" name="protection" checked={encrypted} onChange={() => changeMode(true)} />
            <span>
              <b>
                <LockKeyhole size={15} aria-hidden /> Encrypted
              </b>
              <small>Requires your passphrase to restore.</small>
            </span>
          </label>
          <label>
            <input type="radio" name="protection" checked={!encrypted} onChange={() => changeMode(false)} />
            <span>
              <b>Plain JSON</b>
              <small>Anyone with the file can read its contents.</small>
            </span>
          </label>
        </fieldset>
        {encrypted && available && (
          <>
            <div className="field">
              <label htmlFor={id}>Passphrase</label>
              <input
                id={id}
                ref={first}
                type={reveal ? 'text' : 'password'}
                autoComplete="new-password"
                spellCheck={false}
                disabled={pending}
                autoCapitalize="none"
                autoCorrect="off"
                aria-invalid={submitted && !!invalid}
                aria-describedby={id + '-hint ' + id + '-validation'}
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
              />
              <small id={id + '-hint'}>
                Use at least 12 non-space characters. Spaces are preserved. Maximum 1,024 characters.
              </small>
              <span id={id + '-validation'} className="error" aria-live="polite">
                {submitted && invalid}
              </span>
            </div>
            <div className="field">
              <label htmlFor={id + '-confirm'}>Confirm passphrase</label>
              <input
                id={id + '-confirm'}
                ref={second}
                type={reveal ? 'text' : 'password'}
                autoComplete="new-password"
                spellCheck={false}
                disabled={pending}
                autoCapitalize="none"
                autoCorrect="off"
                aria-invalid={submitted && !!mismatch}
                aria-describedby={id + '-match'}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
              <span id={id + '-match'} className="error" aria-live="polite">
                {submitted && mismatch}
              </span>
            </div>
            <label className="hq-check">
              <input
                disabled={pending}
                checked={reveal}
                type="checkbox"
                onChange={(e) => setReveal(e.target.checked)}
              />
              Show passphrases
            </label>
            <p className="muted">Keep this passphrase somewhere safe. Headquarters can’t recover it.</p>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" aria-live="polite" disabled={pending || (encrypted && !available)}>
            {pending ? 'Encrypting…' : 'Download backup'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

export function Unlock({
  file,
  onUnlock,
  onCancel,
}: {
  file: Encrypted
  onUnlock: (data: Data) => void
  onCancel: () => void
}) {
  const [phrase, setPhrase] = useState('')
  const [reveal, setReveal] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const active = useRef(true)
  const id = useId()
  useEffect(() => {
    active.current = true
    field.current?.focus()
    return () => {
      active.current = false
    }
  }, [])
  async function unlock() {
    if (pending || !phrase) return
    setPending(true)
    setError('')
    setReveal(false)
    try {
      const data = await unlockWorkspace(file, phrase)
      if (!active.current) return
      setPhrase('')
      onUnlock(data)
    } catch {
      if (!active.current) return
      setError(unlockError)
      setPending(false)
      requestAnimationFrame(() => field.current?.select())
    }
  }
  return (
    <form
      className="unlock-backup"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        void unlock()
      }}
    >
      <b>
        <LockKeyhole size={15} aria-hidden /> Encrypted backup
      </b>
      {supportsEncryption() ? (
        <>
          <label className="field">
            Passphrase
            <input
              type={reveal ? 'text' : 'password'}
              ref={field}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
              autoCorrect="off"
              disabled={pending}
              value={phrase}
              aria-invalid={!!error}
              aria-describedby={id}
              onChange={(e) => {
                setPhrase(e.target.value)
                setError('')
              }}
            />
          </label>
          <label className="hq-check">
            <input
              type="checkbox"
              checked={reveal}
              disabled={pending}
              onChange={(e) => setReveal(e.target.checked)}
            />
            Show passphrase
          </label>
          <p className="error" role="alert" id={id}>
            {error}
          </p>
        </>
      ) : (
        <p className="error" role="alert">
          {unavailable}
        </p>
      )}
      <div className="actions">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          className="btn primary"
          aria-live="polite"
          disabled={!phrase || pending || !supportsEncryption()}
        >
          {pending ? 'Unlocking…' : 'Unlock backup'}
        </button>
      </div>
    </form>
  )
}
