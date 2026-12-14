import { useState } from 'react'
import { useHQ } from './store'
import { copyDraft } from './utils'

// Field order can differ between a freshly created item and its validated copy.
export function recordVersion(value: unknown) {
  return JSON.stringify(value, (_, field) =>
    field && typeof field === 'object' && !Array.isArray(field)
      ? Object.fromEntries(
          Object.keys(field)
            .sort()
            .map((name) => [name, field[name]]),
        )
      : field,
  )
}

export function useRecordConflict(
  current: unknown,
  onClose: () => void,
  mode?: 'duplicate' | 'comment',
  onReload?: () => void,
  baseline?: string,
) {
  const { ensureCurrent, reloadEditor, replacementPending } = useHQ()
  const [opened] = useState(() => recordVersion(current))
  const [copied, setCopied] = useState('')
  const stale = (baseline ?? opened) !== recordVersion(current)
  const removed = current == null
  const confirmDiscard = () =>
    window.confirm(
      removed
        ? 'Discard your unsaved edits? This item was deleted in another tab.'
        : 'Discard your unsaved edits and load the latest version?',
    )
  function dismiss() {
    if (!(stale || replacementPending) || window.confirm('Discard your unsaved edits?')) onClose()
  }
  const check = (copy = false) =>
    ensureCurrent() && !replacementPending && (copy ? stale && mode === 'duplicate' : !stale)
  const notice = stale && !replacementPending && (
    <div className="field full">
      <p className="error" role="alert">
        This {mode === 'comment' ? 'comment' : 'item'} {removed ? 'was deleted' : 'changed'} in another tab.
        Your edits are still here.
      </p>
      <div className="actions">
        {mode !== 'duplicate' && (
          <button
            className="btn"
            type="button"
            onClick={async (e) => setCopied(await copyDraft(e.currentTarget.form))}
          >
            Copy text
          </button>
        )}
        <button
          className="btn"
          type="button"
          onClick={() => {
            if (!ensureCurrent() || !confirmDiscard()) return
            if (removed) onClose()
            else (onReload ?? reloadEditor)()
          }}
        >
          {removed ? 'Discard edits' : 'Load latest'}
        </button>
      </div>
      {copied && <p role="status">{copied}</p>}
    </div>
  )
  return { stale, check, notice, dismiss }
}
