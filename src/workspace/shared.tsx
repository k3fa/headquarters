import { useRef, useState } from 'react'
import { ArrowLeft, ExternalLink, Search, Trash2, X } from 'lucide-react'
import { asDate, safeUrl } from '../utils'
import type { progress } from './logic'

export function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="ws-search">
      <Search size={16} aria-hidden />
      <input
        ref={input}
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <button
          className="icon-btn"
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onChange('')
            input.current?.focus()
          }}
        >
          <X size={15} />
        </button>
      )}
    </div>
  )
}

export function Filters<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: T
  options: readonly T[]
  onChange: (value: T) => void
}) {
  return (
    <div className="ws-filters" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>
          {option}
        </button>
      ))}
    </div>
  )
}

export function Empty({ title, label, action }: { title: string; label: string; action: () => void }) {
  return (
    <div className="empty ws-empty">
      <h2>{title}</h2>
      <button type="button" className="btn" onClick={action}>
        {label}
      </button>
    </div>
  )
}

export function Back({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="ws-link ws-back">
      <ArrowLeft size={16} aria-hidden />
      {label}
    </button>
  )
}

export function Source({ url, label = 'Open source' }: { url: string; label?: string }) {
  const href = safeUrl(url)
  if (!href) return null
  return (
    <a className="ws-link" href={href} target="_blank" rel="noopener noreferrer" title={new URL(href).host}>
      {label}
      <ExternalLink size={14} aria-hidden />
    </a>
  )
}

export function Progress({ value }: { value: ReturnType<typeof progress> }) {
  return (
    <span className="ws-progress">
      <progress
        aria-label="Milestones completed"
        aria-valuetext={value.completed + ' of ' + value.total}
        value={value.completed}
        max={value.total || 1}
      />
      <span aria-hidden>
        {value.completed}/{value.total}
      </span>
    </span>
  )
}

const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

export function DateText({ date }: { date: string }) {
  return date ? <time dateTime={date}>{shortDate.format(asDate(date))}</time> : null
}

export function TitleField({
  label = 'Title',
  value,
  onChange,
}: {
  label?: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className="field full">
      {label}
      <input value={value} required maxLength={240} autoFocus onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

export function SourceField({
  value,
  onChange,
  label = 'Source URL',
}: {
  label?: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <label className="field full">
      {label}
      <input
        value={value}
        type="url"
        placeholder="https://"
        maxLength={2048}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}

export function invalidSource(value: string) {
  return value.trim() && !safeUrl(value) ? 'Enter an http or https link without a username or password.' : ''
}

export function FormActions({
  onClose,
  error,
  saveLabel = 'Save',
  onDelete,
  warning,
}: {
  onClose: () => void
  error?: string
  saveLabel?: string
  onDelete?: () => void
  warning?: string
}) {
  const [confirm, setConfirm] = useState(false)
  if (confirm && onDelete)
    return (
      <div className="ws-confirm">
        <p role="alert">{warning || 'Delete this item?'}</p>
        <div className="actions">
          <button type="submit" hidden disabled />
          <button type="button" autoFocus className="btn" onClick={() => setConfirm(false)}>
            Keep
          </button>
          <button type="button" className="btn danger" onClick={onDelete}>
            Confirm delete
          </button>
        </div>
      </div>
    )
  return (
    <>
      {error && (
        <p role="alert" className="ws-error">
          {error}
        </p>
      )}
      <div className="actions ws-actions">
        {onDelete && (
          <button className="btn danger" type="button" onClick={() => setConfirm(true)}>
            <Trash2 size={15} aria-hidden />
            Delete
          </button>
        )}
        <button className="btn" type="button" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" type="submit">
          {saveLabel}
        </button>
      </div>
    </>
  )
}
