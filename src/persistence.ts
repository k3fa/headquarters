import { textSlice } from './textSlice'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AppContext, Data, Page } from './types'
import { empty, sample } from './sample'
import { readWorkspace, serializeWorkspace, WorkspaceLimitError } from './validation'
import { clearFileLinks } from './fileLinks/storage'
import { uid } from './utils'

const storageKey = 'headquarters.workspace.v1'
export const staleReview =
  'Your workspace changed in another tab. Review the latest workspace before continuing.'
export const warnings = {
  ready: '',
  pending: 'Your latest changes are only in this tab. Export a copy or try saving again.',
  conflict:
    'Another tab saved changes while yours were pending. Export your copy before loading the latest workspace.',
  cleared: 'Browser storage was cleared. This tab still has a copy of your workspace.',
  damaged:
    'Could not reopen your saved workspace. A temporary sample is open. Save a copy of the original, then restore a backup or clear the workspace in Settings.',
  unreadable: 'Could not open changes from another tab. Export your changes before leaving.',
  replacement: 'The workspace was replaced in another tab. Your unsaved drafts are still here.',
}
type Snapshot = {
  data: Data
  raw: string | null
  generation: string
  status: keyof typeof warnings
  problem?: string
}

function stored(raw: string): Snapshot {
  return { ...readWorkspace(raw), raw, status: 'ready' }
}
function firstRun(): Data {
  return { ...empty(), setupStep: 'profile' }
}
function initial(): Snapshot {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(storageKey)
    if (raw !== null) return stored(raw)
    const data = firstRun()
    const encoded = JSON.stringify(data)
    localStorage.setItem(storageKey, encoded)
    return { data, raw: encoded, generation: '', status: 'ready' }
  } catch {
    return {
      data: raw === null ? firstRun() : sample(),
      raw,
      generation: '',
      status: raw === null ? 'pending' : 'damaged',
    }
  }
}
function failedSave(base: Snapshot, data: Data, reason: unknown): Snapshot {
  const problem =
    reason instanceof WorkspaceLimitError
      ? 'Changes aren’t saved. ' +
        reason.message +
        ' This copy will need to be reduced before you can restore it.'
      : undefined
  return { ...base, data, status: 'pending', problem }
}
function record(draft: Data, description?: string, area?: Page) {
  if (!description) return
  draft.history.unshift({
    id: uid(),
    title: textSlice(description, 0, 500),
    page: area ?? 'brief',
    created: new Date().toISOString(),
  })
  draft.history = draft.history.slice(0, 500)
}
async function exclusive<T>(action: () => T | Promise<T>): Promise<T> {
  return navigator.locks ? await navigator.locks.request(storageKey, action) : action()
}

export function usePersistence(
  toast: AppContext['toast'],
  hasDraft: () => boolean,
  resetSession: () => void,
  activePage: () => Page,
) {
  const [state, setState] = useState(initial)
  // Keep save status and the exact persisted bytes together. In a storage
  // callback React may not yet have rendered the last failed write.
  const snapshot = useRef(state)
  const publish = useCallback((next: Snapshot) => {
    snapshot.current = next
    setState(next)
  }, [])

  const reconcile = useCallback(
    (discard = false) => {
      const base = snapshot.current
      let raw: string | null
      try {
        raw = localStorage.getItem(storageKey)
      } catch {
        if (base.status === 'ready') publish({ ...base, status: 'pending' })
        // A temporary session that has never had storage can still edit
        // in memory and export. Persisted operations remain guarded below.
        return base.raw === null && base.status === 'pending'
      }
      if (raw === base.raw && !discard) return base.status !== 'replacement'
      if (raw === null) {
        publish({ ...base, raw, status: 'cleared' })
        return false
      }
      let next: Snapshot
      try {
        next = stored(raw)
      } catch {
        publish({ ...base, raw, status: 'unreadable' })
        return false
      }
      const replacement = base.generation !== next.generation
      if (!discard && (base.status !== 'ready' || (replacement && hasDraft()))) {
        const status =
          base.status === 'replacement' || (replacement && hasDraft()) ? 'replacement' : 'conflict'
        if (status !== base.status) publish({ ...base, status })
        return false
      }
      publish(next)
      if (replacement || discard) resetSession()
      toast(
        replacement
          ? next.generation.startsWith('restore:')
            ? 'Workspace restored in another tab.'
            : 'Workspace reset in another tab.'
          : 'Workspace updated in another tab',
      )
      // The event that triggered this read still belongs to the old render.
      return false
    },
    [hasDraft, publish, resetSession, toast],
  )
  const ensureCurrent = useCallback(() => reconcile(), [reconcile])

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      // A suspended tab may receive several events after the final write.
      // Always read the latest value. clear() has a null key.
      if (event.key === storageKey || event.key === null) ensureCurrent()
    }
    const resume = () => {
      if (!document.hidden) ensureCurrent()
    }
    addEventListener('storage', sync)
    addEventListener('focus', resume)
    addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
    ensureCurrent()
    return () => {
      removeEventListener('storage', sync)
      removeEventListener('focus', resume)
      removeEventListener('pageshow', resume)
      document.removeEventListener('visibilitychange', resume)
    }
  }, [ensureCurrent])

  function write(base: Snapshot, draft: Data) {
    const raw = serializeWorkspace(draft, base.generation)
    if (snapshot.current !== base || localStorage.getItem(storageKey) !== base.raw) return false
    if (raw === base.raw && base.status === 'ready') return true
    localStorage.setItem(storageKey, raw)
    publish({ data: draft, raw, generation: base.generation, status: 'ready' })
    return true
  }

  const update = useCallback<AppContext['update']>(
    (fn, description, area) => {
      const base = snapshot.current
      if (base.status === 'replacement') return
      const draft = structuredClone(base.data)
      fn(draft)
      record(draft, description, area ?? activePage())
      if (base.status === 'ready' || base.status === 'pending') {
        try {
          if (write(base, draft)) return
          const cleared = localStorage.getItem(storageKey) === null
          publish({
            ...base,
            data: draft,
            raw: cleared ? null : base.raw,
            status: cleared ? 'cleared' : 'conflict',
          })
        } catch (reason) {
          publish(failedSave(base, draft, reason))
        }
      } else publish({ ...base, data: draft })
    },
    [publish, activePage],
  )

  const guardedUpdate = useCallback<AppContext['guardedUpdate']>(
    async (fn, description, area) => {
      const base = snapshot.current
      try {
        return await exclusive(() => {
          if (base.status !== 'ready' || snapshot.current !== base || !ensureCurrent()) return false
          const draft = structuredClone(base.data)
          if (!fn(draft)) return false
          record(draft, description, area ?? activePage())
          return write(base, draft)
        })
      } catch {
        return false
      }
    },
    [ensureCurrent, activePage],
  )

  const replaceWorkspace = useCallback<AppContext['replaceWorkspace']>(
    async (next, expected, kind, active) => {
      const base = snapshot.current
      const generation = kind + ':' + uid()
      const raw = serializeWorkspace(next, generation)
      const verify = () => {
        if (
          !active() ||
          expected !== base.data ||
          base !== snapshot.current ||
          base.status === 'conflict' ||
          base.status === 'replacement' ||
          !ensureCurrent() ||
          localStorage.getItem(storageKey) !== base.raw
        )
          throw new Error(staleReview)
      }
      await exclusive(async () => {
        verify()
        let committed = false
        try {
          // Check again inside the IndexedDB transaction. If the workspace write
          // fails, abort the pending deletion of the old file handles as well.
          await clearFileLinks(() => {
            verify()
            try {
              localStorage.setItem(storageKey, raw)
            } catch {
              throw new Error('Could not save the replacement. Check browser storage and try again.')
            }
            committed = true
            publish({ data: next, raw, generation, status: 'ready' })
          })
        } catch (reason) {
          if (committed && snapshot.current.raw === raw && localStorage.getItem(storageKey) === raw) {
            if (base.raw === null) localStorage.removeItem(storageKey)
            else localStorage.setItem(storageKey, base.raw)
            publish(base)
          }
          throw reason
        }
      })
    },
    [ensureCurrent, publish],
  )

  const retry = async () => {
    const base = snapshot.current
    if (base.status !== 'pending' && base.status !== 'cleared') return
    try {
      await exclusive(() => {
        if (snapshot.current !== base) return
        if (write(base, base.data)) toast('All changes saved on this device.')
        else ensureCurrent()
      })
    } catch (reason) {
      if (snapshot.current === base) publish(failedSave(base, base.data, reason))
    }
  }
  const loadLatest = () => {
    if (window.confirm('Load the latest workspace? Unsaved changes and drafts in this tab will be lost.'))
      reconcile(true)
  }
  return { state, update, guardedUpdate, replaceWorkspace, retry, loadLatest, ensureCurrent }
}
